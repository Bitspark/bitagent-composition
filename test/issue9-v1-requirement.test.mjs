import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { composeBundle } from '../src/providers/repository-composition.mjs';
import { createBundleRequest, createLock, digestLock } from '../src/data/model.mjs';

const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();

test('v1 refuses a missing declared program before spawning its command', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bitagent-v1-requirement-'));
  const source = path.join(root, 'source');
  mkdirSync(path.join(source, '.bitagent'), { recursive: true });
  writeFileSync(path.join(source, 'repository-role.json'), JSON.stringify({ schema: 'bitspark.repository-role/v1', role: 'implementation', serves: [], uses: [] }));
  writeFileSync(path.join(source, '.bitagent', 'targets.json'), JSON.stringify({
    form: 'bitspark.repository-targets/v1',
    sources: [],
    targets: {
      build: {
        purpose: 'build',
        commands: { any: [process.execPath, '-e', 'process.exit(0)'] },
        requires: { needs: [{ program: 'bitagent-command-that-does-not-exist' }] },
      },
    },
  }));
  writeFileSync(path.join(source, 'README.md'), 'fixture\n');
  try {
    git(source, ['init', '--quiet']);
    git(source, ['config', 'user.email', 'issue9-v1@example.invalid']);
    git(source, ['config', 'user.name', 'Issue 9 v1']);
    git(source, ['add', '.']);
    git(source, ['commit', '--quiet', '-m', 'fixture']);
    const commit = git(source, ['rev-parse', 'HEAD']);
    const lock = createLock({
      compositionId: 'issue9-v1-requirement',
      family: 'fixture',
      product: 'fixture',
      picks: [{ id: 'part', role: 'implementation', kind: 'implementation', exclusive: true, source: { type: 'git', repository: 'fixture/part', url: 'https://example.invalid/part.git', commit }, buildProfile: 'build' }],
      policy: { network: 'off' },
    });
    const request = createBundleRequest({
      lock,
      expectedLockDigest: digestLock(lock),
      output: { archivePath: 'bundle.zip', format: 'zip', mode: 'runtime', includeEvidence: false, includeTestReports: false, rootDirectory: 'fixture' },
      build: { installDependencies: false, runTests: false, failOnTestFailure: true, cleanCheckout: true, cachePolicy: 'disabled', sourceDateEpoch: 0 },
      verification: { verifyGitCommit: true, verifyTreeDigest: false, verifyInterfaceClaims: true, reopenArchive: true },
      execution: { network: 'off' },
    });
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(lock), sources: [{ pickId: 'part', root: source }] };
    await assert.rejects(() => composeBundle({ request, sources, outDirectory: path.join(root, 'output') }), (error) => {
      assert.equal(error.code, 'build_requirements_unsatisfied');
      assert.match(error.message, /bitagent-command-that-does-not-exist/);
      assert.equal(error.details.program, 'bitagent-command-that-does-not-exist');
      return true;
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});



