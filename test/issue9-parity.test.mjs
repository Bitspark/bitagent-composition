import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseZip } from '../src/providers/zip-format.mjs';
import { createShippedRepositoryProvider } from '../src/providers/repository/v2.mjs';
import { repositoryProviderBundleKind } from '../src/codecs/repository-bundle-provider.mjs';

const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bitagent-issue9-parity-'));
  mkdirSync(path.join(root, '.bitagent'), { recursive: true });
  git(root, ['init', '--quiet']);
  git(root, ['config', 'user.email', 'issue9-parity@example.invalid']);
  git(root, ['config', 'user.name', 'Issue 9 parity']);
  return root;
}

async function compose(source, targets = {}, execution = { network: 'off', timeoutMs: 2000 }) {
  writeFileSync(path.join(source, '.bitagent', 'targets.json'), JSON.stringify({ targets }));
  git(source, ['add', '.']);
  git(source, ['commit', '--quiet', '-m', 'fixture']);
  const pick = { id: 'part', role: 'implementation', kind: 'repository', source: { repository: 'fixture/repository', commit: git(source, ['rev-parse', 'HEAD']) }, ...(targets.build === undefined ? {} : { buildProfile: 'build' }), ...(targets.test === undefined ? {} : { runProfile: 'test' }) };
  const provider = createShippedRepositoryProvider({ request: { lock: { picks: [pick] }, execution }, sources: { sources: [{ pickId: pick.id, root: source }] }, outDirectory: path.join(source, 'out') });
  const result = await provider.compose({ node: { kind: repositoryProviderBundleKind, facts: [], slots: {} } });
  const manifest = result.manifest.facts.find(([name]) => name === 'json')[1];
  const archive = result.archive.facts.find(([name]) => name === 'uri')[1];
  return { result, manifest, archive };
}

test('shipped runner refuses a tracked symbolic link like version one', async () => {
  const root = fixture();
  try {
    writeFileSync(path.join(root, 'target.txt'), 'target\n');
    try { symlinkSync('target.txt', path.join(root, 'tracked-link')); } catch { return; }
    await assert.rejects(() => compose(root), (error) => error?.code === 'source_symlink');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('installed links are retained and each generated file keeps its producing step', async () => {
  const root = fixture();
  try {
    const command = (file, body) => [process.execPath, '-e', `require('node:fs').${body}('${file}','ok\\n')`];
    const { manifest, archive } = await compose(root, {
      install: { commands: { any: [process.execPath, '-e', "require('node:fs').writeFileSync('installed.txt','ok\\n'); require('node:fs').symlinkSync('installed.txt','installed-link.txt')"] } },
      build: { commands: { any: command('built.txt', 'writeFileSync') } },
      test: { commands: { any: command('tested.txt', 'writeFileSync') } },
    });
    const byPath = new Map(manifest.files.map((file) => [file.path, file]));
    assert.equal(byPath.get('components/part/installed.txt').origin.name, 'part/build/install');
    assert.equal(byPath.get('components/part/built.txt').origin.name, 'part/build/build');
    assert.equal(byPath.get('components/part/tested.txt').origin.name, 'part/test/test');
    assert.equal(byPath.get('components/part/installed-link.txt').type, 'symlink');
    const entries = new Map(parseZip(readFileSync(archive)).map((entry) => [entry.name, entry]));
    assert.equal(entries.get('bundle/components/part/installed-link.txt').type, 'symlink');
    assert.equal(entries.get('bundle/components/part/installed-link.txt').linkTarget, 'installed.txt');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('shipped runner reads tracked files larger than one MiB', async () => {
  const root = fixture();
  try {
    writeFileSync(path.join(root, 'large.bin'), Buffer.alloc(2 * 1024 * 1024, 7));
    const { manifest } = await compose(root, { build: { commands: { any: [process.execPath, '-e', 'process.exit(0)'] } } });
    assert.equal(manifest.files.find((file) => file.path === 'components/part/large.bin').size, 2 * 1024 * 1024);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('shipped runner installs by default when an install target exists', async () => {
  const root = fixture();
  try {
    const { manifest } = await compose(root, {
      install: { commands: { any: [process.execPath, '-e', "require('node:fs').writeFileSync('installed.txt','ok\\n')"] } },
      test: { commands: { any: [process.execPath, '-e', "if (require('node:fs').readFileSync('installed.txt','utf8') !== 'ok\\n') process.exit(1)"] } },
    });
    assert.deepEqual(manifest.commands.map((command) => command.name), ['part/build/install', 'part/test/test']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('shipped runner names timeout refusals and does not flatten them into generic failures', async () => {
  const root = fixture();
  try {
    await assert.rejects(() => compose(root, { build: { commands: { any: [process.execPath, '-e', 'setTimeout(() => {}, 1000)'] } } }, { network: 'off', timeoutMs: 20 }), (error) => {
      assert.equal(error?.code, 'execution_timeout');
      assert.match(error.message, /target build timed out/);
      assert.equal(error.details.commandStatus, 'timed_out');
      return true;
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
