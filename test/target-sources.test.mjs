import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { composeBundle, parseZip } from '../src/providers/repository-composition.mjs';
import { createBundleRequest, createLock, digestLock } from '../src/data/composition/model.mjs';

function git(root, ...args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function commit(root, message) {
  execFileSync('git', ['-C', root, 'add', '.']);
  execFileSync('git', ['-C', root, '-c', 'user.name=composition-test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', message]);
  return git(root, 'rev-parse', 'HEAD');
}

function repository(parent, name, role, content) {
  const root = path.join(parent, name);
  mkdirSync(path.join(root, '.bitagent'), { recursive: true });
  writeFileSync(path.join(root, 'repository-role.json'), JSON.stringify({ schema: 'bitspark.repository-role/v1', role, serves: [], uses: [] }));
  writeFileSync(path.join(root, '.bitagent', 'targets.json'), JSON.stringify({ form: 'bitspark.repository-targets/v1', sources: [], targets: { test: { purpose: 'test', commands: { any: ['node', '--version'] } } } }));
  writeFileSync(path.join(root, 'src.txt'), content);
  execFileSync('git', ['init', '-q', root]);
  return { root, commit: commit(root, `${role} fixture`) };
}

function implementationRepository(parent) {
  const root = path.join(parent, 'implementation');
  mkdirSync(path.join(root, '.bitagent'), { recursive: true });
  writeFileSync(path.join(root, 'repository-role.json'), JSON.stringify({ schema: 'bitspark.repository-role/v1', role: 'implementation', serves: [], uses: [] }));
  writeFileSync(path.join(root, '.bitagent', 'targets.json'), JSON.stringify({
    form: 'bitspark.repository-targets/v1',
    sources: [{ id: 'contract', repository: 'fixture/interface', role: 'interface', pathVariable: 'CONTRACT_DIR' }],
    targets: { build: { purpose: 'build', commands: { any: ['node', 'build.mjs'] } } },
  }));
  writeFileSync(path.join(root, 'build.mjs'), 'import { mkdirSync, readFileSync, writeFileSync } from "node:fs"; mkdirSync("dist", { recursive: true }); writeFileSync("dist/entry.mjs", readFileSync(`${process.env.CONTRACT_DIR}/src.txt`, "utf8"));\n');
  return { root, commit: (() => { execFileSync('git', ['init', '-q', root]); return commit(root, 'implementation fixture'); })() };
}

test('target source declarations mount the matching locked checkout through pathVariable', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-target-source-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'contract-source\n');
    const implementationRepo = implementationRepository(directory);
    const lock = createLock({
      compositionId: 'target-source-compose', family: 'fixture', product: 'fixture',
      picks: [
        { id: 'interface', role: 'contract-interface', kind: 'interface', version: '1.0.0', exclusive: true, source: { type: 'git', repository: 'fixture/interface', url: 'https://example.invalid/interface.git', commit: interfaceRepo.commit } },
        { id: 'implementation', role: 'contract-implementation', kind: 'implementation', exclusive: true, source: { type: 'git', repository: 'fixture/implementation', url: 'https://example.invalid/implementation.git', commit: implementationRepo.commit }, buildProfile: 'build', outputs: [{ name: 'dist', path: 'dist', required: true, kind: 'runtime' }] },
      ],
      policy: { network: 'off' },
    });
    const request = createBundleRequest({ lock, expectedLockDigest: digestLock(lock), output: { archivePath: 'bundle.zip', format: 'zip', mode: 'runtime', includeEvidence: false, includeTestReports: false, rootDirectory: 'target-source-bundle' }, build: { installDependencies: false, runTests: false, failOnTestFailure: true, cleanCheckout: true, cachePolicy: 'disabled', sourceDateEpoch: 0 }, verification: { verifyGitCommit: true, verifyTreeDigest: false, verifyInterfaceClaims: true, reopenArchive: true }, execution: { network: 'off' } });
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    const composed = await composeBundle({ request, sources, outDirectory: path.join(directory, 'out') });
    const entries = parseZip(readFileSync(composed.archivePath));
    const output = entries.find((entry) => entry.name.endsWith('/components/implementation/dist/entry.mjs'));
    assert.ok(output);
    assert.equal(output.bytes.toString('utf8'), 'contract-source\n');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
