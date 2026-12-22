import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseZip } from '../src/providers/zip-format.mjs';
import { verifyBundleManifestV2, verifyBundleV2Archive } from '../src/v2/index.mjs';
import { createRepositoryRegistryV2, createShippedRepositoryProvider } from '../src/providers/repository/v2.mjs';
import { repositoryArtifactKind, repositoryLockKind, repositoryManifestKind, repositoryPickKind, repositoryProviderBundleKind } from '../src/codecs/repository-bundle-provider.mjs';

const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();

test('need 12 composes a repository through the shipped v2 provider without the v1 composer', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bitagent-need12-'));
  const source = path.join(root, 'source');
  const output = path.join(root, 'output');
  mkdirSync(path.join(source, '.bitagent'), { recursive: true });
  writeFileSync(path.join(source, 'README.md'), 'source\n');
  writeFileSync(path.join(source, 'run.mjs'), "import { readFileSync } from 'node:fs'; if (readFileSync('generated.txt', 'utf8') !== 'built\\n') process.exit(1);\n");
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
    const archiveMetadata = JSON.parse(parsedEntries.find((entry) => entry.name === 'bundle-archive.json').bytes.toString('utf8'));
    assert.equal(archiveMetadata.policy.compression, 'deflate');
    assert.ok(entries.includes('bundle/components/component/README.md'));
    assert.ok(entries.includes('bundle/components/component/.gitignore'));
    assert.ok(!entries.includes('bundle-inputs/components/component/.env.local'));
    assert.ok(!entries.includes('bundle/components/component/.env.local'));
    assert.ok(entries.includes('bundle/components/component/generated.txt'));
    const manifest = manifestPack.facts.find(([name]) => name === 'json')[1];
    assert.equal(manifest.components[0].id, 'component');
    assert.ok(manifest.files.every((file) => file.producer?.kind === repositoryPickKind && file.producer.path.length === 2));
    assert.ok(!manifest.inputs || manifest.inputs.length === 0);
    assert.doesNotThrow(() => verifyBundleV2Archive({ archivePath }));
    const cliProof = execFileSync(process.execPath, [path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/bitagent-bundle.mjs'), 'verify', '--archive', archivePath], { encoding: 'utf8' });
    assert.equal(JSON.parse(cliProof).form, 'bitspark.bundle-archive/2');
    assert.deepEqual(manifest.commands.map((command) => command.name), ['component/build/build', 'component/test/test']);
    assert.ok(manifest.commands.every((command) => command.limits.timeoutMs === 2000 && command.limits.maxStdoutBytes === 32 * 1024 * 1024 && command.limits.network === 'off'));
    assert.deepEqual(manifest.requirements, { facts: [{ name: 'node', version: '24' }], needs: ['node >=24'] });
    assert.deepEqual(manifest.metadata.tool, { name: '@bitspark/bitagent-composition', version: '0.1.0' });
    assert.deepEqual(manifest.metadata.execution, { timeoutMs: 2000, maxStdoutBytes: 32 * 1024 * 1024, maxStderrBytes: 32 * 1024 * 1024, network: 'off' });
    const payload = new Map(parsedEntries.filter((entry) => entry.name.startsWith('bundle/')).map((entry) => [entry.name.slice('bundle/'.length), entry]));
    const inputPayload = new Map(parsedEntries.filter((entry) => entry.name.startsWith('bundle-inputs/')).map((entry) => [entry.name.slice('bundle-inputs/'.length), entry]));
    assert.deepEqual(verifyBundleManifestV2(manifest, { outputs: payload, inputs: inputPayload }), manifest);
    const unpacked = path.join(root, 'unpacked');
    mkdirSync(unpacked, { recursive: true });
    for (const entry of parsedEntries) {
      const target = path.join(unpacked, ...entry.name.split('/'));
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, entry.bytes);
    }
    const run = execFileSync(process.execPath, ['run.mjs'], { cwd: path.join(unpacked, 'bundle', 'components', 'component'), encoding: 'utf8' });
    assert.equal(run, '');
    const decomposed = await registry.decompose(result);
    assert.equal(decomposed.form, 'bitspark.bundle-declaration/2');
    assert.equal(decomposed.kind, repositoryProviderBundleKind);
    assert.equal(decomposed.slots.lock.length, 1);
    assert.equal(decomposed.slots.picks.length, 1);
    assert.equal(decomposed.slots.picks[0].facts.find(([name]) => name === 'id')[1], 'component');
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

test('shipped repository builds receive a handed repository through the declared path variable', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bitagent-need12-handoff-'));
  const dependency = path.join(root, 'dependency');
  const handoff = path.join(root, 'handoff');
  const source = path.join(root, 'source');
  for (const directory of [dependency, source]) mkdirSync(path.join(directory, '.bitagent'), { recursive: true });
  mkdirSync(handoff, { recursive: true });
  writeFileSync(path.join(dependency, 'dep.txt'), 'dependency\n');
  writeFileSync(path.join(handoff, 'handed.txt'), 'handed\n');
  writeFileSync(path.join(source, 'run.mjs'), "import { readFileSync } from 'node:fs'; if (readFileSync('generated.txt', 'utf8') !== 'used\\n') process.exit(1);\n");
  writeFileSync(path.join(source, '.bitagent', 'targets.json'), JSON.stringify({
    sources: [{ id: 'dependency', repository: 'fixture/dependency', role: 'interface', pathVariable: 'DEP_REPO' }, { id: 'handed-repository', pathVariable: 'HANDOFF' }],
    targets: { build: { commands: { any: [process.execPath, '-e', "const fs=require('node:fs'); const path=require('node:path'); if (fs.readFileSync(path.join(process.env.DEP_REPO,'dep.txt'),'utf8') !== 'dependency\\n' || fs.readFileSync(path.join(process.env.HANDOFF,'handed.txt'),'utf8') !== 'handed\\n') process.exit(1); fs.writeFileSync('generated.txt','used\\n')"] } } },
  }));
  const init = (directory) => { git(directory, ['init', '--quiet']); git(directory, ['config', 'user.email', 'need12@example.invalid']); git(directory, ['config', 'user.name', 'Need 12']); git(directory, ['add', '.']); git(directory, ['commit', '--quiet', '-m', 'fixture']); return git(directory, ['rev-parse', 'HEAD']); };
  try {
    const dependencyCommit = init(dependency);
    init(handoff);
    const sourceCommit = init(source);
    const picks = [
      { id: 'component', role: 'implementation', kind: 'repository', source: { repository: 'fixture/main', commit: sourceCommit }, buildProfile: 'build' },
      { id: 'dependency', role: 'interface', kind: 'repository', source: { repository: 'fixture/dependency', commit: dependencyCommit } },
    ];
    const provider = createShippedRepositoryProvider({ request: { lock: { picks }, execution: { network: 'off', timeoutMs: 2000 } }, sources: { sources: [{ pickId: 'component', root: source }, { pickId: 'dependency', root: dependency }], inputs: [{ name: 'handed-repository', root: handoff }] }, outDirectory: path.join(root, 'output') });
    const registry = createRepositoryRegistryV2({ provider, implementationDigest: `sha256:${'b'.repeat(64)}` });
    const result = await registry.compose({ form: 'bitspark.bundle-declaration/2', kind: repositoryProviderBundleKind, facts: [], slots: { lock: [{ form: 'bitspark.bundle-declaration/2', kind: repositoryLockKind, facts: [['id', 'lock']], slots: {} }], picks: picks.map((pick) => ({ form: 'bitspark.bundle-declaration/2', kind: repositoryPickKind, facts: [['id', pick.id]], slots: {} })) } });
    const archivePath = result.slots.archive[0].facts.find(([name]) => name === 'uri')[1];
    const entries = parseZip(readFileSync(archivePath)).map((entry) => entry.name);
    assert.ok(entries.includes('bundle/components/component/generated.txt'));
    assert.ok(entries.includes('bundle/components/component/run.mjs'));
    assert.ok(entries.includes('bundle-inputs/handed-repository/handed.txt'));
    assert.ok(entries.includes('bundle-inputs/dependency/dep.txt'));
    assert.ok(!entries.includes('bundle/components/component/.bitagent/target-sources/dependency/dep.txt'));
    const manifest = result.slots.manifest[0].facts.find(([name]) => name === 'json')[1];
    const dependencyInput = manifest.inputs.find((file) => file.path === 'dependency/dep.txt');
    assert.equal(dependencyInput?.origin?.type, 'committed');
    assert.equal(dependencyInput?.origin?.commit, dependencyCommit);
    registry.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('shipped v2 checks machine facts before running a target command', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bitagent-need12-requirements-'));
  const source = path.join(root, 'source');
  const output = path.join(root, 'output');
  mkdirSync(path.join(source, '.bitagent'), { recursive: true });
  writeFileSync(path.join(source, '.bitagent', 'targets.json'), JSON.stringify({
    targets: {
      build: { commands: { any: [process.execPath, '-e', "require('node:fs').writeFileSync('ran.txt','wrong\n')"] }, requires: { facts: [{ name: 'node', atLeast: '999.0.0' }] } },
    },
  }));
  try {
    git(source, ['init', '--quiet']);
    git(source, ['config', 'user.email', 'need12@example.invalid']);
    git(source, ['config', 'user.name', 'Need 12']);
    git(source, ['add', '.']);
    git(source, ['commit', '--quiet', '-m', 'fixture']);
    const commit = git(source, ['rev-parse', 'HEAD']);
    const pick = { id: 'component', role: 'implementation', kind: 'repository', source: { repository: 'fixture/repository', commit }, buildProfile: 'build' };
    const provider = createShippedRepositoryProvider({ request: { lock: { picks: [pick] } }, sources: { sources: [{ pickId: pick.id, root: source }] }, outDirectory: output });
    await assert.rejects(() => provider.compose({ node: { kind: repositoryProviderBundleKind, facts: [], slots: {} } }), (error) => {
      assert.equal(error.code, 'build_requirements_unsatisfied');
      assert.equal(error.details.category, 'fact');
      assert.equal(error.details.requirement.name, 'node');
      return true;
    });
    assert.equal(existsSync(path.join(source, 'ran.txt')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('shipped v2 checks program needs before spawning a target command', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bitagent-need12-needs-'));
  const source = path.join(root, 'source');
  const output = path.join(root, 'output');
  mkdirSync(path.join(source, '.bitagent'), { recursive: true });
  writeFileSync(path.join(source, '.bitagent', 'targets.json'), JSON.stringify({
    targets: {
      build: { commands: { any: [process.execPath, '-e', "require('node:fs').writeFileSync('ran.txt','wrong\n')"] }, requires: { needs: [{ program: 'bitagent-command-that-does-not-exist' }] } },
    },
  }));
  try {
    git(source, ['init', '--quiet']);
    git(source, ['config', 'user.email', 'need12@example.invalid']);
    git(source, ['config', 'user.name', 'Need 12']);
    git(source, ['add', '.']);
    git(source, ['commit', '--quiet', '-m', 'fixture']);
    const commit = git(source, ['rev-parse', 'HEAD']);
    const pick = { id: 'component', role: 'implementation', kind: 'repository', source: { repository: 'fixture/repository', commit }, buildProfile: 'build' };
    const provider = createShippedRepositoryProvider({ request: { lock: { picks: [pick] } }, sources: { sources: [{ pickId: pick.id, root: source }] }, outDirectory: output });
    await assert.rejects(() => provider.compose({ node: { kind: repositoryProviderBundleKind, facts: [], slots: {} } }), (error) => {
      assert.equal(error.code, 'build_requirements_unsatisfied');
      assert.equal(error.details.category, 'program');
      assert.equal(error.details.program, 'bitagent-command-that-does-not-exist');
      return true;
    });
    assert.equal(existsSync(path.join(source, 'ran.txt')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('shipped v2 records unobservable address and secret needs without refusing the target', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bitagent-need12-unknown-needs-'));
  const source = path.join(root, 'source');
  const output = path.join(root, 'output');
  mkdirSync(path.join(source, '.bitagent'), { recursive: true });
  writeFileSync(path.join(source, '.bitagent', 'targets.json'), JSON.stringify({
    targets: {
      build: {
        commands: { any: [process.execPath, '-e', "require('node:fs').writeFileSync('ran.txt','ok\\n')"] },
        requires: { needs: [{ address: 'registry.example.invalid:443' }, { secret: 'PACKAGE_TOKEN' }] },
      },
    },
  }));
  try {
    git(source, ['init', '--quiet']);
    git(source, ['config', 'user.email', 'need12@example.invalid']);
    git(source, ['config', 'user.name', 'Need 12']);
    git(source, ['add', '.']);
    git(source, ['commit', '--quiet', '-m', 'fixture']);
    const commit = git(source, ['rev-parse', 'HEAD']);
    const pick = { id: 'component', role: 'implementation', kind: 'repository', source: { repository: 'fixture/repository', commit }, buildProfile: 'build' };
    const provider = createShippedRepositoryProvider({
      request: { lock: { picks: [pick] }, execution: { network: 'off', timeoutMs: 2000 } },
      sources: { sources: [{ pickId: pick.id, root: source }] },
      outDirectory: output,
    });
    const result = await provider.compose({ node: { kind: repositoryProviderBundleKind, facts: [], slots: {} } });
    const manifest = result.manifest.facts.find(([name]) => name === 'json')[1];
    assert.deepEqual(manifest.requirements.needs, [{ address: 'registry.example.invalid:443' }, { secret: 'PACKAGE_TOKEN' }]);
    assert.deepEqual(manifest.requirements.unchecked, [
      { target: 'build', kind: 'address', status: 'unchecked', reason: 'shipped repository runner cannot observe this requirement' },
      { target: 'build', kind: 'secret', status: 'unchecked', reason: 'shipped repository runner cannot observe this requirement' },
    ]);
    assert.deepEqual(manifest.commands[0].requires.unchecked, manifest.requirements.unchecked);
    assert.ok(manifest.files.some((file) => file.path === 'components/component/ran.txt'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('shipped v2 names a missing program in its refusal message', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bitagent-need12-missing-program-message-'));
  const source = path.join(root, 'source');
  mkdirSync(path.join(source, '.bitagent'), { recursive: true });
  writeFileSync(path.join(source, '.bitagent', 'targets.json'), JSON.stringify({
    targets: {
      build: { commands: { any: [process.execPath, '-e', 'process.exit(0)'] }, requires: { needs: [{ program: 'bitagent-command-that-does-not-exist' }] } },
    },
  }));
  try {
    git(source, ['init', '--quiet']);
    git(source, ['config', 'user.email', 'need12@example.invalid']);
    git(source, ['config', 'user.name', 'Need 12']);
    git(source, ['add', '.']);
    git(source, ['commit', '--quiet', '-m', 'fixture']);
    const commit = git(source, ['rev-parse', 'HEAD']);
    const pick = { id: 'component', role: 'implementation', kind: 'repository', source: { repository: 'fixture/repository', commit }, buildProfile: 'build' };
    const provider = createShippedRepositoryProvider({
      request: { lock: { picks: [pick] } },
      sources: { sources: [{ pickId: pick.id, root: source }] },
      outDirectory: path.join(root, 'output'),
    });
    await assert.rejects(() => provider.compose({ node: { kind: repositoryProviderBundleKind, facts: [], slots: {} } }), (error) => {
      assert.equal(error.code, 'build_requirements_unsatisfied');
      assert.match(error.message, /bitagent-command-that-does-not-exist/);
      assert.equal(error.details.program, 'bitagent-command-that-does-not-exist');
      return true;
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
