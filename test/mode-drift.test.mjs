import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { composeBundle } from '../src/providers/repository-composition.mjs';
import { createBundleRequest, createLock, digestLock } from '../src/data/model.mjs';

function git(root, ...args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

test('compose accepts a worktree whose executable mode differs from the committed index', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-mode-drift-'));
  try {
    const root = path.join(directory, 'interface');
    mkdirSync(path.join(root, '.bitagent'), { recursive: true });
    writeFileSync(path.join(root, 'repository-role.json'), JSON.stringify({ schema: 'bitspark.repository-role/v1', role: 'fixture-interface', serves: [], uses: [] }));
    writeFileSync(path.join(root, '.bitagent', 'targets.json'), JSON.stringify({ form: 'bitspark.repository-targets/v1', sources: [], targets: { test: { purpose: 'test', commands: { any: ['node', '--version'] } } } }));
    writeFileSync(path.join(root, 'source.txt'), 'mode-only drift\n');
    execFileSync('git', ['init', '-q', root]);
    execFileSync('git', ['-C', root, 'add', '.']);
    execFileSync('git', ['-C', root, 'update-index', '--chmod=+x', 'source.txt']);
    execFileSync('git', ['-C', root, '-c', 'user.name=composition-test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'mode-only fixture']);
    const commit = git(root, 'rev-parse', 'HEAD');
    const lock = createLock({
      compositionId: 'mode-drift',
      family: 'fixture',
      product: 'fixture',
      picks: [{ id: 'interface', role: 'fixture-interface', kind: 'interface', version: '1.0.0', exclusive: true, source: { type: 'git', repository: 'fixture/interface', url: 'https://example.invalid/interface.git', commit } }],
      policy: { network: 'off' },
    });
    const request = createBundleRequest({
      lock,
      expectedLockDigest: digestLock(lock),
      output: { archivePath: 'bundle.zip', format: 'zip', mode: 'source', includeEvidence: false, includeTestReports: false, rootDirectory: 'mode-drift' },
      build: { installDependencies: false, runTests: false, failOnTestFailure: true, cleanCheckout: true, cachePolicy: 'disabled', sourceDateEpoch: 0 },
      verification: { verifyGitCommit: true, verifyTreeDigest: false, verifyInterfaceClaims: true, reopenArchive: true },
      execution: { network: 'off' },
    });
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(lock), sources: [{ pickId: 'interface', root }] };
    const composed = await composeBundle({ request, sources, outDirectory: path.join(directory, 'out') });
    assert.equal(composed.result.status, 'succeeded');
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
