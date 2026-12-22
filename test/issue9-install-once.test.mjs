import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createShippedRepositoryProvider } from '../src/providers/repository/v2.mjs';
import { repositoryProviderBundleKind } from '../src/codecs/repository-bundle-provider.mjs';

const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();

test('shipped runner executes an install child only once', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bitagent-install-once-'));
  const source = path.join(root, 'source');
  mkdirSync(path.join(source, '.bitagent'), { recursive: true });
  writeFileSync(path.join(source, '.bitagent', 'targets.json'), JSON.stringify({ targets: {
    install: { commands: { any: [process.execPath, '-e', "require('node:fs').writeFileSync('installed.txt','ok\\n')"] } },
    build: { children: ['install'], commands: { any: [process.execPath, '-e', "require('node:fs').writeFileSync('built.txt','ok\\n')"] } },
  } }));
  try {
    git(source, ['init', '--quiet']);
    git(source, ['config', 'user.email', 'install-once@example.invalid']);
    git(source, ['config', 'user.name', 'Install once']);
    git(source, ['add', '.']);
    git(source, ['commit', '--quiet', '-m', 'fixture']);
    const pick = { id: 'part', role: 'implementation', kind: 'repository', source: { repository: 'fixture/repository', commit: git(source, ['rev-parse', 'HEAD']) }, buildProfile: 'build' };
    const provider = createShippedRepositoryProvider({ request: { lock: { picks: [pick] } }, sources: { sources: [{ pickId: pick.id, root: source }] }, outDirectory: path.join(root, 'output') });
    const result = await provider.compose({ node: { kind: repositoryProviderBundleKind, facts: [], slots: {} } });
    const manifest = result.manifest.facts.find(([name]) => name === 'json')[1];
    assert.deepEqual(manifest.commands.map((command) => command.name), ['part/build/install', 'part/build/build']);
    assert.deepEqual(manifest.steps.map((step) => step.name), ['part/build/install', 'part/build/build']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});