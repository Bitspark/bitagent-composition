import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRepositoryRegistryV2, createShippedRepositoryProvider } from '../src/providers/repository/v2.mjs';
import { repositoryLockKind, repositoryPickKind, repositoryProviderBundleKind } from '../src/codecs/repository-bundle-provider.mjs';

const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();

test('shipped repository steps record declared credential and address evidence without secrets', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bitagent-need15-'));
  const source = path.join(root, 'source');
  const output = path.join(root, 'output');
  mkdirSync(path.join(source, '.bitagent'), { recursive: true });
  writeFileSync(path.join(source, 'README.md'), 'source\n');
  writeFileSync(path.join(source, '.bitagent', 'targets.json'), JSON.stringify({
    targets: {
      build: {
        requires: { secrets: [{ use: 'packages', command: 0, tool: 'npm', reach: 'npm.pkg.github.com:443' }] },
        commands: { any: [process.execPath, '-e', "require('node:fs').writeFileSync('generated.txt','built\\n')"] },
      },
      test: {
        requires: { secrets: [] },
        commands: { any: [process.execPath, '-e', "if (require('node:fs').readFileSync('generated.txt','utf8') !== 'built\\n') process.exit(1)"] },
      },
    },
  }));
  try {
    git(source, ['init', '--quiet']);
    git(source, ['config', 'user.email', 'need15@example.invalid']);
    git(source, ['config', 'user.name', 'Need 15']);
    git(source, ['add', '.']);
    git(source, ['commit', '--quiet', '-m', 'fixture']);
    const commit = git(source, ['rev-parse', 'HEAD']);
    const pick = { id: 'component', role: 'implementation', kind: 'repository', source: { repository: 'fixture/repository', commit }, buildProfile: 'build', runProfile: 'test' };
    const provider = createShippedRepositoryProvider({ request: { lock: { picks: [pick] } }, sources: { sources: [{ pickId: pick.id, root: source }] }, outDirectory: output });
    const registry = createRepositoryRegistryV2({ provider, implementationDigest: `sha256:${'a'.repeat(64)}` });
    const result = await registry.compose({
      form: 'bitspark.bundle-declaration/2',
      kind: repositoryProviderBundleKind,
      facts: [],
      slots: {
        lock: [{ form: 'bitspark.bundle-declaration/2', kind: repositoryLockKind, facts: [['id', 'lock']], slots: {} }],
        picks: [{ form: 'bitspark.bundle-declaration/2', kind: repositoryPickKind, facts: [['id', 'component']], slots: {} }],
      },
    });
    const manifest = result.slots.manifest[0].facts.find(([name]) => name === 'json')[1];
    assert.deepEqual(manifest.steps.map((step) => [step.name, step.evidence]), [
      ['component/build/build', { credential: 'used', addresses: { status: 'known', values: ['npm.pkg.github.com:443'] } }],
      ['component/test/test', { credential: 'not-used', addresses: { status: 'known', values: [] } }],
    ]);
    assert.equal(JSON.stringify(manifest).includes('packages'), false);
    registry.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
