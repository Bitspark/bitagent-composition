import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { composeBundle, verifyArchiveFile } from '../src/materialize.mjs';
import { createBundleRequest, createLock, digestLock, validateBundleResult } from '../src/phase1.mjs';

function git(root, ...args) { return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
function repository(parent, name, role, content) {
  const root = path.join(parent, name);
  mkdirSync(path.join(root, '.bitagent'), { recursive: true });
  writeFileSync(path.join(root, 'repository-role.json'), JSON.stringify({ schema: 'bitspark.repository-role/v1', role, serves: role === 'interface' ? ['fixture-interface'] : [], uses: role === 'implementation' ? ['fixture-interface'] : [] }, null, 2));
  writeFileSync(path.join(root, '.bitagent', 'targets.json'), JSON.stringify({ form: 'bitspark.repository-targets/v1', sources: [], targets: { test: { purpose: 'test', commands: { any: ['node', '--version'] }, requires: { facts: [{ name: 'node', atLeast: '20.0.0' }] } } } }, null, 2));
  writeFileSync(path.join(root, 'src.txt'), content);
  execFileSync('git', ['init', '-q', root]);
  execFileSync('git', ['-C', root, 'add', '.']);
  execFileSync('git', ['-C', root, '-c', 'user.name=composition-test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture']);
  return { root, commit: git(root, 'rev-parse', 'HEAD') };
}

function requestFor(interfaceRepo, implementationRepo, archivePath) {
  const lock = createLock({ compositionId: 'fixture-compose', family: 'fixture', product: 'fixture', picks: [
    { id: 'interface', role: 'contract-one-interface', kind: 'interface', version: '1.0.0', exclusive: true, source: { type: 'git', repository: 'fixture/interface', url: 'https://example.invalid/interface.git', commit: interfaceRepo.commit } },
    { id: 'implementation', role: 'contract-one-implementation', kind: 'implementation', exclusive: true, source: { type: 'git', repository: 'fixture/implementation', url: 'https://example.invalid/implementation.git', commit: implementationRepo.commit }, fulfils: [{ interface: 'interface', version: '1.0.0', contractCommit: interfaceRepo.commit }], dependsOn: ['interface'] },
  ], policy: { network: 'off' } });
  return createBundleRequest({ lock, expectedLockDigest: digestLock(lock), output: { archivePath, format: 'zip', mode: 'source', includeEvidence: false, includeTestReports: false, rootDirectory: 'fixture-compose' }, build: { installDependencies: false, runTests: false, failOnTestFailure: true, cleanCheckout: true, cachePolicy: 'disabled', sourceDateEpoch: 0 }, verification: { verifyGitCommit: true, verifyTreeDigest: false, verifyInterfaceClaims: true, reopenArchive: true }, execution: { network: 'off', environment: { IGNORED: 'identity-only' }, workDirectory: 'C:/different' } });
}

test('compose creates and reopens a deterministic source archive', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-test-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    const request = requestFor(interfaceRepo, implementationRepo, 'bundle.zip');
    const lockDigest = digestLock(request.lock);
    const sources = { form: 'bitagent.composition.sources/1', lockDigest, sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    const first = composeBundle({ request, sources, outDirectory: path.join(directory, 'first') });
    const second = composeBundle({ request, sources, outDirectory: path.join(directory, 'second') });
    assert.deepEqual(readFileSync(first.archivePath), readFileSync(second.archivePath));
    assert.equal(validateBundleResult(first.result).status, 'succeeded');
    const unpacked = path.join(directory, 'unpacked');
    const verified = verifyArchiveFile({ archivePath: first.archivePath, into: unpacked, expectedBundleDigest: first.result.archive.sha256, expectedLockDigest: lockDigest });
    assert.equal(verified.proof.bundleId, first.manifest.bundleId);
    assert.equal(readFileSync(path.join(unpacked, 'fixture-compose', 'components', 'implementation', 'src.txt'), 'utf8'), 'implementation');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('compose reads committed Git bytes when a Windows checkout uses CRLF', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-eol-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'alpha\nbeta\n');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    execFileSync('git', ['-C', interfaceRepo.root, 'config', 'core.autocrlf', 'true']);
    writeFileSync(path.join(interfaceRepo.root, '.gitattributes'), 'src.txt text eol=crlf\n');
    execFileSync('git', ['-C', interfaceRepo.root, 'add', '.gitattributes']);
    execFileSync('git', ['-C', interfaceRepo.root, '-c', 'user.name=composition-test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'declare Windows checkout EOL']);
    interfaceRepo.commit = git(interfaceRepo.root, 'rev-parse', 'HEAD');
    rmSync(path.join(interfaceRepo.root, 'src.txt'));
    execFileSync('git', ['-C', interfaceRepo.root, 'checkout', '-f', 'HEAD', '--', 'src.txt']);
    assert.equal(readFileSync(path.join(interfaceRepo.root, 'src.txt'), 'utf8'), 'alpha\r\nbeta\r\n');
    assert.equal(git(interfaceRepo.root, 'status', '--porcelain'), '');
    const request = requestFor(interfaceRepo, implementationRepo, 'bundle.zip');
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    const result = composeBundle({ request, sources, outDirectory: path.join(directory, 'out') });
    const unpacked = path.join(directory, 'unpacked');
    verifyArchiveFile({ archivePath: result.archivePath, into: unpacked, expectedBundleDigest: result.result.archive.sha256 });
    assert.equal(readFileSync(path.join(unpacked, 'fixture-compose', 'components', 'interface', 'src.txt'), 'utf8'), 'alpha\nbeta\n');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('compose refuses a changed or untracked source folder', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-dirty-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    writeFileSync(path.join(implementationRepo.root, 'untracked.txt'), 'dirty');
    const request = requestFor(interfaceRepo, implementationRepo, 'bundle.zip');
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    assert.throws(() => composeBundle({ request, sources, outDirectory: path.join(directory, 'out') }), /dirty work tree/i);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
