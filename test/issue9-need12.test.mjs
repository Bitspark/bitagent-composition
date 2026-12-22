import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseZip } from '../src/providers/zip-format.mjs';
import { verifyBundleManifestV2 } from '../src/v2/index.mjs';
import { createRepositoryRegistryV2, createShippedRepositoryProvider } from '../src/providers/repository/v2.mjs';
import { repositoryArtifactKind, repositoryLockKind, repositoryManifestKind, repositoryPickKind, repositoryProviderBundleKind } from '../src/codecs/repository-bundle-provider.mjs';

const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();

test('need 12 composes a repository through the shipped v2 provider without the v1 composer', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bitagent-need12-'));
  const source = path.join(root, 'source');
  const output = path.join(root, 'output');
  mkdirSync(path.join(source, '.bitagent'), { recursive: true });
  writeFileSync(path.join(source, 'README.md'), 'source\n');
  writeFileSync(path.join(source, '.gitignore'), '.env.local\n');
  writeFileSync(path.join(source, '.env.local'), 'PRIVATE=must-not-be-bundled\n');
  writeFileSync(path.join(source, '.bitagent', 'targets.json'), JSON.stringify({
    targets: {
      build: { commands: { any: [process.execPath, '-e', "require('node:fs').writeFileSync('generated.txt','built\\n')"] }, requires: { facts: [{ name: 'node', version: '24' }], needs: ['node >=24'] } },
      test: { commands: { any: [process.execPath, '-e', "if (require('node:fs').readFileSync('generated.txt','utf8') !== 'built\\n') process.exit(1)"] } },
    },
  }));
  try {
    git(source, ['init', '--quiet']);
    git(source, ['config', 'user.email', 'need12@example.invalid']);
    git(source, ['config', 'user.name', 'Need 12']);
    git(source, ['add', '.']);
    git(source, ['commit', '--quiet', '-m', 'fixture']);
    const commit = git(source, ['rev-parse', 'HEAD']);
    const pick = { id: 'component', role: 'implementation', kind: 'repository', source: { repository: 'fixture/repository', commit }, buildProfile: 'build', runProfile: 'test' };
    const provider = createShippedRepositoryProvider({
      request: { lock: { picks: [pick] }, execution: { network: 'off', timeoutMs: 2000 } },
      sources: { sources: [{ pickId: pick.id, root: source }] },
      outDirectory: output,
    });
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
    assert.equal(result.form, 'bitspark.bundle-materialized/2');
    const archive = result.slots.archive[0];
    const manifestPack = result.slots.manifest[0];
    assert.equal(archive.kind, repositoryArtifactKind);
    assert.equal(manifestPack.kind, repositoryManifestKind);
    assert.equal(result.slots.components[0].facts.find(([name]) => name === 'id')[1], 'component');
    const archivePath = archive.facts.find(([name]) => name === 'uri')[1];
    const parsedEntries = parseZip(readFileSync(archivePath));
    const entries = parsedEntries.map((entry) => entry.name);
    assert.ok(entries.includes('bundle-inputs/components/component/README.md'));
    assert.ok(entries.includes('bundle-inputs/components/component/.gitignore'));
    assert.ok(!entries.includes('bundle-inputs/components/component/.env.local'));
    assert.ok(!entries.includes('bundle/components/component/.env.local'));
    assert.ok(entries.includes('bundle/components/component/generated.txt'));
    const manifest = manifestPack.facts.find(([name]) => name === 'json')[1];
    assert.equal(manifest.components[0].id, 'component');
    assert.ok(manifest.files.every((file) => file.producer?.kind === 'bitspark.repository.bundle/1'));
    assert.ok(manifest.inputs.some((file) => file.path === 'components/component/README.md' && file.role === 'input'));
    assert.deepEqual(manifest.commands.map((command) => command.name), ['component/build/build', 'component/test/test']);
    assert.ok(manifest.commands.every((command) => command.limits.timeoutMs === 2000 && command.limits.maxStdoutBytes === 32 * 1024 * 1024 && command.limits.network === 'off'));
    assert.deepEqual(manifest.requirements, { facts: [{ name: 'node', version: '24' }], needs: ['node >=24'] });
    assert.deepEqual(manifest.metadata.tool, { name: '@bitspark/bitagent-composition', version: '0.1.0' });
    assert.deepEqual(manifest.metadata.execution, { timeoutMs: 2000, maxStdoutBytes: 32 * 1024 * 1024, maxStderrBytes: 32 * 1024 * 1024, network: 'off' });
    const payload = new Map(parsedEntries.filter((entry) => entry.name.startsWith('bundle/')).map((entry) => [entry.name.slice('bundle/'.length), entry]));
    const inputPayload = new Map(parsedEntries.filter((entry) => entry.name.startsWith('bundle-inputs/')).map((entry) => [entry.name.slice('bundle-inputs/'.length), entry]));
    assert.deepEqual(verifyBundleManifestV2(manifest, { outputs: payload, inputs: inputPayload }), manifest);
    assert.doesNotMatch(readFileSync(new URL('../src/providers/repository/v2.mjs', import.meta.url), 'utf8'), /composeBundle|verifyArchiveFile/);
    registry.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('shipped v2 refuses a Git submodule before copying the source workspace', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bitagent-need12-gitlink-'));
  const nested = path.join(root, 'nested');
  const source = path.join(root, 'source');
  try {
    mkdirSync(nested, { recursive: true });
    writeFileSync(path.join(nested, 'README.md'), 'nested\n');
    git(nested, ['init', '--quiet']);
    git(nested, ['config', 'user.email', 'need12@example.invalid']);
    git(nested, ['config', 'user.name', 'Need 12']);
    git(nested, ['add', '.']);
    git(nested, ['commit', '--quiet', '-m', 'nested']);
    const nestedCommit = git(nested, ['rev-parse', 'HEAD']);

    mkdirSync(source, { recursive: true });
    writeFileSync(path.join(source, 'README.md'), 'source\n');
    git(source, ['init', '--quiet']);
    git(source, ['config', 'user.email', 'need12@example.invalid']);
    git(source, ['config', 'user.name', 'Need 12']);
    git(source, ['add', '.']);
    git(source, ['commit', '--quiet', '-m', 'source']);
    git(source, ['update-index', '--add', '--cacheinfo', `160000,${nestedCommit},vendor`]);
    git(source, ['commit', '--quiet', '-m', 'gitlink']);
    const commit = git(source, ['rev-parse', 'HEAD']);
    const pick = { id: 'component', role: 'implementation', kind: 'repository', source: { repository: 'fixture/repository', commit } };
    const provider = createShippedRepositoryProvider({
      request: { lock: { picks: [pick] } },
      sources: { sources: [{ pickId: pick.id, root: source }] },
      outDirectory: path.join(root, 'output'),
    });
    await assert.rejects(() => provider.compose({ node: { kind: repositoryProviderBundleKind, facts: [], slots: {} } }), (error) => error?.code === 'source_symlink');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
