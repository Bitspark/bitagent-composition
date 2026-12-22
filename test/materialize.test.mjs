import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, cpSync, symlinkSync, statSync, truncateSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { composeBundle, composeBundleDeclaration, verifyArchiveFile, parseZip, writeZip } from '../src/providers/repository-composition.mjs';
import { digestBytes } from '../src/providers/zip-format.mjs';
import { BundleRegistry } from '../src/providers/bundle-registry.mjs';
import { createBundleRequest, createLock, digestLock, validateBundleResult } from '../src/data/model.mjs';
import { canonicalJson } from '../src/data/json.mjs';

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

function runtimeRepository(parent) {
  const root = path.join(parent, 'runtime');
  mkdirSync(path.join(root, '.bitagent'), { recursive: true });
  mkdirSync(path.join(root, 'vendor', 'fixture-dependency'), { recursive: true });
  writeFileSync(path.join(root, 'repository-role.json'), JSON.stringify({ schema: 'bitspark.repository-role/v1', role: 'implementation', serves: [], uses: ['fixture-interface'] }, null, 2));
  writeFileSync(path.join(root, '.bitagent', 'targets.json'), JSON.stringify({
    form: 'bitspark.repository-targets/v1',
    sources: [],
    targets: {
      install: { purpose: 'build', commands: { any: ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'] }, requires: { needs: [{ program: 'npm' }] } },
      build: { purpose: 'build', commands: { any: ['node', 'build.mjs'] }, requires: { needs: [{ program: 'node' }] } },
      test: { purpose: 'test', commands: { any: ['npm', 'test'] }, requires: { needs: [{ program: 'npm' }] } },
      run: { purpose: 'run', commands: { any: ['node', 'launch.mjs'] }, requires: { needs: [{ program: 'node' }, { program: 'postgres' }] } },
    },
  }, null, 2));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ type: 'module', private: true, scripts: { test: 'node test.mjs' }, dependencies: { 'fixture-dependency': 'file:vendor/fixture-dependency' } }, null, 2));
  writeFileSync(path.join(root, 'vendor', 'fixture-dependency', 'package.json'), JSON.stringify({ name: 'fixture-dependency', version: '1.0.0', type: 'module', exports: './index.mjs' }, null, 2));
  writeFileSync(path.join(root, 'vendor', 'fixture-dependency', 'index.mjs'), 'export const value = "installed";\n');
  writeFileSync(path.join(root, 'build.mjs'), 'import { chmodSync, mkdirSync, writeFileSync } from "node:fs"; mkdirSync("dist", { recursive: true }); writeFileSync("dist/entry.mjs", "export const built = true;\\n"); chmodSync("dist/entry.mjs", 0o755);\n');
  writeFileSync(path.join(root, 'launch.mjs'), '#!/usr/bin/env node\nconsole.log("launch");\n');
  writeFileSync(path.join(root, 'test.mjs'), 'import { value } from "fixture-dependency"; if (value !== "installed") process.exit(9);\n');
  const npmExecutable = process.platform === 'win32' ? process.execPath : 'npm';
  const npmArguments = process.platform === 'win32' ? [path.join(process.env.APPDATA ?? '', 'npm', 'node_modules', 'npm', 'bin', 'npm-cli.js'), 'install', '--package-lock-only', '--ignore-scripts', '--offline', '--no-audit', '--no-fund'] : ['install', '--package-lock-only', '--ignore-scripts', '--offline', '--no-audit', '--no-fund'];
  execFileSync(npmExecutable, npmArguments, { cwd: root, stdio: 'ignore' });
  execFileSync('git', ['init', '-q', root]);
  execFileSync('git', ['-C', root, 'add', '.']);
  execFileSync('git', ['-C', root, 'update-index', '--chmod=+x', 'build.mjs', 'launch.mjs']);
  execFileSync('git', ['-C', root, '-c', 'user.name=composition-test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'runtime fixture']);
  return { root, commit: git(root, 'rev-parse', 'HEAD') };
}

function compositeRuntimeRepository(parent) {
  const result = runtimeRepository(parent);
  const targetsPath = path.join(result.root, '.bitagent', 'targets.json');
  const targets = JSON.parse(readFileSync(targetsPath, 'utf8'));
  targets.targets.prepare = { purpose: 'run', commands: { any: ['node', '-e', 'process.stdout.write("prepare\\n")'] }, requires: { needs: [{ program: 'node' }] } };
  targets.targets.serve = { purpose: 'run', commands: { any: ['node', '-e', 'process.stdout.write("serve\\n")'] }, requires: { needs: [{ program: 'node' }] } };
  targets.targets.run = { purpose: 'run', children: ['prepare', 'serve'] };
  writeFileSync(targetsPath, JSON.stringify(targets, null, 2));
  execFileSync('git', ['-C', result.root, 'add', '.bitagent/targets.json']);
  execFileSync('git', ['-C', result.root, '-c', 'user.name=composition-test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'composite run target']);
  return { ...result, commit: git(result.root, 'rev-parse', 'HEAD') };
}

function requestFor(interfaceRepo, implementationRepo, archivePath) {
  const lock = createLock({ compositionId: 'fixture-compose', family: 'fixture', product: 'fixture', picks: [
    { id: 'interface', role: 'contract-one-interface', kind: 'interface', version: '1.0.0', exclusive: true, source: { type: 'git', repository: 'fixture/interface', url: 'https://example.invalid/interface.git', commit: interfaceRepo.commit } },
    { id: 'implementation', role: 'contract-one-implementation', kind: 'implementation', exclusive: true, source: { type: 'git', repository: 'fixture/implementation', url: 'https://example.invalid/implementation.git', commit: implementationRepo.commit }, fulfils: [{ interface: 'interface', version: '1.0.0', contractCommit: interfaceRepo.commit }], dependsOn: ['interface'] },
  ], policy: { network: 'off' } });
  return createBundleRequest({ lock, expectedLockDigest: digestLock(lock), output: { archivePath, format: 'zip', mode: 'source', includeEvidence: false, includeTestReports: false, rootDirectory: 'fixture-compose' }, build: { installDependencies: false, runTests: false, failOnTestFailure: true, cleanCheckout: true, cachePolicy: 'disabled', sourceDateEpoch: 0 }, verification: { verifyGitCommit: true, verifyTreeDigest: false, verifyInterfaceClaims: true, reopenArchive: true }, execution: { network: 'off', environment: { IGNORED: 'identity-only' }, workDirectory: 'C:/different' } });
}

function replacePickSource(request, pickId, source) {
  const lock = createLock({ ...request.lock, picks: request.lock.picks.map((pick) => pick.id === pickId ? { ...pick, source: { ...pick.source, ...source } } : pick) });
  return createBundleRequest({ ...request, lock, expectedLockDigest: digestLock(lock) });
}

function runtimeRequest(runtimeRepo, archivePath, mode = 'runtime') {
  const lock = createLock({ compositionId: 'fixture-runtime', family: 'fixture', product: 'fixture', picks: [
    { id: 'runtime', role: 'contract-one-implementation', kind: 'implementation', exclusive: true, source: { type: 'git', repository: 'fixture/runtime', url: 'https://example.invalid/runtime.git', commit: runtimeRepo.commit }, buildProfile: 'build', runProfile: 'run', runOutput: 'package', outputs: [{ name: 'package', path: '.', required: true, kind: 'runtime' }] },
  ], policy: { network: 'off' } });
  return createBundleRequest({ lock, expectedLockDigest: digestLock(lock), output: { archivePath, format: 'zip', mode, includeEvidence: false, includeTestReports: false, rootDirectory: 'fixture-runtime' }, build: { installDependencies: true, runTests: true, failOnTestFailure: true, cleanCheckout: true, cachePolicy: 'disabled', sourceDateEpoch: 0 }, verification: { verifyGitCommit: true, verifyTreeDigest: false, verifyInterfaceClaims: true, reopenArchive: true }, execution: { network: 'off' } });
}

test('compose creates and reopens a deterministic source archive', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-test-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    const request = requestFor(interfaceRepo, implementationRepo, 'bundle.zip');
    const lockDigest = digestLock(request.lock);
    const sources = { form: 'bitagent.composition.sources/1', lockDigest, sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    const first = await composeBundle({ request, sources, outDirectory: path.join(directory, 'first') });
    const second = await composeBundle({ request, sources, outDirectory: path.join(directory, 'second') });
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

test('source subdirectory picks include only committed files below the folder without targets', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-subdirectory-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    mkdirSync(path.join(implementationRepo.root, 'docs', 'nested'), { recursive: true });
    writeFileSync(path.join(implementationRepo.root, 'docs', 'guide.md'), '# guide\n');
    writeFileSync(path.join(implementationRepo.root, 'docs', 'nested', 'readme.md'), '# nested\n');
    writeFileSync(path.join(implementationRepo.root, 'outside.txt'), 'outside\n');
    rmSync(path.join(implementationRepo.root, '.bitagent', 'targets.json'));
    execFileSync('git', ['-C', implementationRepo.root, 'add', '-A']);
    execFileSync('git', ['-C', implementationRepo.root, '-c', 'user.name=composition-test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'subdirectory source']);
    implementationRepo.commit = git(implementationRepo.root, 'rev-parse', 'HEAD');
    const request = replacePickSource(requestFor(interfaceRepo, implementationRepo, 'bundle.zip'), 'implementation', { commit: implementationRepo.commit, subdirectory: 'docs' });
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    const composed = await composeBundle({ request, sources, outDirectory: path.join(directory, 'out') });
    const component = composed.manifest.components.find((value) => value.pickId === 'implementation');
    assert.equal(component.subdirectory, 'docs');
    assert.match(component.sourceDigest, /^sha256:[0-9a-f]{64}$/);
    assert.deepEqual(composed.manifest.files.filter((file) => file.component === 'implementation').map((file) => file.path), [
      'fixture-compose/components/implementation/docs/guide.md',
      'fixture-compose/components/implementation/docs/nested/readme.md',
    ]);
    assert.equal(composed.manifest.files.some((file) => file.path.endsWith('/implementation/outside.txt')), false);

    const missing = replacePickSource(request, 'implementation', { subdirectory: 'missing' });
    await assert.rejects(
      () => composeBundle({ request: missing, sources: { ...sources, lockDigest: digestLock(missing.lock) }, outDirectory: path.join(directory, 'missing') }),
      (error) => error?.code === 'source_invalid' && /subdirectory has no tracked files/i.test(error.message),
    );
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('compose materializes verified lock inputs as top-level input files', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-inputs-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    const inputPath = path.join(directory, 'request.json');
    const inputBytes = Buffer.from('{"question":"hello"}\n', 'utf8');
    writeFileSync(inputPath, inputBytes);
    const baseRequest = requestFor(interfaceRepo, implementationRepo, 'bundle.zip');
    const lock = createLock({ ...baseRequest.lock, inputs: [{ name: 'request.json', digest: digestBytes(inputBytes), mediaType: 'application/json' }] });
    const request = createBundleRequest({ ...baseRequest, lock, expectedLockDigest: digestLock(lock) });
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }], inputs: [{ name: 'request.json', root: inputPath }] };
    const composed = await composeBundle({ request, sources, outDirectory: path.join(directory, 'out') });
    const archiveEntries = new Map(parseZip(readFileSync(composed.archivePath)).map((entry) => [entry.name, entry]));
    const entry = archiveEntries.get('fixture-compose/request.json');
    assert.ok(entry);
    assert.deepEqual(entry.bytes, inputBytes);
    assert.equal(composed.manifest.files.find((file) => file.path === 'fixture-compose/request.json').kind, 'input');
    assert.equal(composed.manifest.files.find((file) => file.path === 'fixture-compose/request.json').component, undefined);
    await assert.rejects(() => composeBundle({ request, sources: { ...sources, inputs: [] }, outDirectory: path.join(directory, 'missing') }), /omit lock input/i);
    await assert.rejects(() => composeBundle({ request, sources: { ...sources, inputs: [{ name: 'request.json', root: interfaceRepo.root + '/src.txt' }] }, outDirectory: path.join(directory, 'mismatch') }), /digest differs/i);
    const collisionLock = createLock({ ...baseRequest.lock, inputs: [{ name: 'components/interface/src.txt', digest: digestBytes(inputBytes), mediaType: 'text/plain' }] });
    const collisionRequest = createBundleRequest({ ...baseRequest, lock: collisionLock, expectedLockDigest: digestLock(collisionLock) });
    await assert.rejects(() => composeBundle({ request: collisionRequest, sources: { ...sources, lockDigest: digestLock(collisionLock), inputs: [{ name: 'components/interface/src.txt', root: inputPath }] }, outDirectory: path.join(directory, 'collision') }), /overlaps/i);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('declaration compose materializes through a registry and writes a deterministic generic archive', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-declaration-'));
  const registry = new BundleRegistry();
  try {
    registry.register('fixture.archive/1', {
      async compose(pack, context) {
        const { facts, slots } = pack;
        await context.context().writeFile('root.txt', Buffer.from(String(pack.facts.find((fact) => fact[0] === 'value')[1])));
        await context.context().copy(pack.slots.child[0], 'child');
        return { kind: pack.kind, facts: [['produced', true]], slots: pack.slots };
      },
    });
    registry.register('fixture.archive-leaf/1', {
      async compose(pack, context) {
        const { facts, slots } = pack;
        await context.context().writeFile('leaf.txt', Buffer.from(String(pack.facts.find((fact) => fact[0] === 'value')[1])));
        return { kind: pack.kind, facts: pack.facts, slots: pack.slots };
      },
    });
    const declaration = {
      kind: 'fixture.archive/1',
      facts: [['value', 'root']],
      slots: { child: [{ kind: 'fixture.archive-leaf/1', facts: [['value', 'leaf']], slots: {} }] },
    };
    const first = await composeBundleDeclaration({ declaration, registry, outDirectory: path.join(directory, 'first') });
    const second = await composeBundleDeclaration({ declaration: structuredClone(declaration), registry, outDirectory: path.join(directory, 'second') });
    assert.deepEqual(readFileSync(first.archivePath), readFileSync(second.archivePath));
    assert.equal(first.bundle.facts[0][0], 'produced');
    assert.equal(first.recipeHash, second.recipeHash);
    const entries = parseZip(readFileSync(first.archivePath));
    assert.deepEqual(entries.map((entry) => entry.name), ['bundle-archive.json', 'bundle-declaration.json', 'bundle/child/leaf.txt', 'bundle/root.txt']);
    assert.equal(entries.find((entry) => entry.name === 'bundle/root.txt').bytes.toString(), 'root');
    assert.equal(entries.find((entry) => entry.name === 'bundle/child/leaf.txt').bytes.toString(), 'leaf');
  } finally {
    registry.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('compose reads a tracked blob larger than one MiB', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-large-blob-'));
  try {
    const large = Buffer.alloc(2 * 1024 * 1024, 0x61);
    const interfaceRepo = repository(directory, 'interface', 'interface', large);
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    const request = requestFor(interfaceRepo, implementationRepo, 'bundle.zip');
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    const composed = await composeBundle({ request, sources, outDirectory: path.join(directory, 'out') });
    const unpacked = path.join(directory, 'unpacked');
    verifyArchiveFile({ archivePath: composed.archivePath, into: unpacked, expectedBundleDigest: composed.result.archive.sha256 });
    assert.deepEqual(readFileSync(path.join(unpacked, 'fixture-compose', 'components', 'interface', 'src.txt')), large);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('compose builds a self-contained offline runtime and preserves executable modes', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-runtime-'));
  try {
    const runtimeRepo = runtimeRepository(directory);
    const request = runtimeRequest(runtimeRepo, 'bundle.zip');
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'runtime', root: runtimeRepo.root }] };
    const composed = await composeBundle({ request, sources, outDirectory: path.join(directory, 'out') });
    assert.equal(composed.result.status, 'succeeded');
    assert.equal(composed.result.components[0].build.status, 'passed');
    assert.equal(composed.result.components[0].tests.status, 'passed');
    assert.deepEqual(composed.result.components[0].steps.map((step) => ({ name: step.name, order: step.order, status: step.status })), [
      { name: 'install', order: 1, status: 'passed' },
      { name: 'build', order: 2, status: 'passed' },
      { name: 'test', order: 3, status: 'passed' },
    ]);
    assert.deepEqual(composed.result.components[0].build.network, { policy: 'off', enforced: false, commands: ['install', 'build'] });
    assert.deepEqual(composed.result.components[0].tests.network, { policy: 'off', enforced: false, commands: ['test'] });
    assert.equal(composed.manifest.mode, 'runtime');
    assert.ok(composed.manifest.files.some((file) => file.path.endsWith('/runtime-platform.json')));
    assert.ok(composed.manifest.files.every((file) => typeof file.executable === 'boolean'));
    assert.equal(composed.manifest.files.find((file) => file.path.endsWith('/runtime-platform.json')).executable, false);
    assert.deepEqual(composed.manifest.commands[0].argv, ['node', 'launch.mjs']);
    assert.equal(composed.manifest.commands[0].cwd, 'fixture-runtime/components/runtime');
    assert.deepEqual(composed.manifest.requirements.needs, [{ program: 'node' }, { program: 'postgres' }]);
    assert.equal(composed.manifest.tool.version, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
    assert.ok(composed.manifest.reproducibility.limitations.includes('tests run in the isolated build workspace; archive reopening does not rerun them'));
    const archiveEntries = parseZip(readFileSync(composed.archivePath));
    const archiveByPath = new Map(archiveEntries.map((entry) => [entry.name, entry]));
    for (const file of composed.manifest.files) assert.equal(file.executable, archiveByPath.get(file.path)?.executable, `manifest executable bit for ${file.path}`);
    assert.equal(composed.manifest.files.find((file) => file.path.endsWith('/components/runtime/launch.mjs')).executable, true);
    assert.equal(composed.manifest.files.find((file) => file.path.endsWith('/lock.json')).executable, false);
    assert.equal(composed.manifest.files.find((file) => file.path.endsWith('/runtime-platform.json')).executable, false);
    assert.equal(archiveByPath.get('fixture-runtime/components/runtime/launch.mjs').executable, true);
    const unpacked = path.join(directory, 'unpacked');
    const verified = verifyArchiveFile({ archivePath: composed.archivePath, into: unpacked, expectedBundleDigest: composed.result.archive.sha256 });
    assert.equal(verified.manifest.entrypoints.length, 0);
    assert.deepEqual(verified.proof.commands[0].argv, ['node', 'launch.mjs']);
    const packageRoot = path.join(unpacked, 'fixture-runtime', 'components', 'runtime');
    const npmRunFile = process.platform === 'win32' ? process.execPath : 'npm';
    const npmRunArgs = process.platform === 'win32' ? [path.join(process.env.APPDATA ?? '', 'npm', 'node_modules', 'npm', 'bin', 'npm-cli.js'), 'test', '--', '--offline'] : ['test', '--', '--offline'];
    const offline = spawnSync(npmRunFile, npmRunArgs, { cwd: packageRoot, encoding: 'utf8', env: { ...process.env, npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false' }, windowsHide: true });
    assert.equal(offline.status, 0, `${offline.stdout}\n${offline.stderr}`);
    assert.equal(readFileSync(path.join(packageRoot, 'node_modules', 'fixture-dependency', 'index.mjs'), 'utf8'), 'export const value = "installed";\n');
    if (process.platform !== 'win32') assert.ok((statSync(path.join(packageRoot, 'dist', 'entry.mjs')).mode & 0o111) !== 0);
    assert.equal(existsSync(path.join(runtimeRepo.root, 'node_modules')), false);

    const sourceRequest = runtimeRequest(runtimeRepo, 'bundle-runtime-and-source.zip', 'runtime-and-source');
    const sourceBundle = await composeBundle({ request: sourceRequest, sources, outDirectory: path.join(directory, 'out') });
    assert.equal(sourceBundle.manifest.mode, 'runtime-and-source');
    assert.ok(sourceBundle.manifest.files.some((file) => file.path.endsWith('/components/runtime/runtime/package.json')));
    assert.ok(sourceBundle.manifest.files.some((file) => file.path.endsWith('/components/runtime/source/package.json')));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('runProfile expands a child-only composite target in declared execution order', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-composite-run-'));
  try {
    const runtimeRepo = compositeRuntimeRepository(directory);
    const request = runtimeRequest(runtimeRepo, 'bundle.zip');
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'runtime', root: runtimeRepo.root }] };
    const composed = await composeBundle({ request, sources, outDirectory: path.join(directory, 'out') });
    assert.deepEqual(composed.manifest.commands.map((command) => ({ target: command.target, argv: command.argv })), [
      { target: 'prepare', argv: ['node', '-e', 'process.stdout.write("prepare\\n")'] },
      { target: 'serve', argv: ['node', '-e', 'process.stdout.write("serve\\n")'] },
    ]);
    assert.deepEqual(composed.manifest.commands.map((command) => command.name), ['runtime/run/1-prepare', 'runtime/run/2-serve']);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('runProfile uses the pick root when multiple runtime outputs are selected without runOutput', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-run-root-'));
  try {
    const runtimeRepo = runtimeRepository(directory);
    const initial = runtimeRequest(runtimeRepo, 'bundle.zip');
    const withoutRunOutput = { ...initial.lock.picks[0] };
    delete withoutRunOutput.runOutput;
    const lock = createLock({ ...initial.lock, picks: [{
      ...withoutRunOutput,
      outputs: [
        { name: 'compiled', path: 'dist', required: true, kind: 'runtime' },
        { name: 'launcher', path: 'launch.mjs', required: true, kind: 'runtime' },
      ],
    }] });
    const request = createBundleRequest({ ...initial, lock, expectedLockDigest: digestLock(lock), build: { ...initial.build, installDependencies: false, runTests: false } });
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(lock), sources: [{ pickId: 'runtime', root: runtimeRepo.root }] };
    const composed = await composeBundle({ request, sources, outDirectory: path.join(directory, 'out') });
    assert.equal(composed.manifest.commands.length, 1);
    assert.equal(composed.manifest.commands[0].cwd, 'fixture-runtime/components/runtime');
    assert.deepEqual(composed.manifest.components[0].outputRoots, ['fixture-runtime/components/runtime']);
    assert.ok(composed.manifest.files.some((file) => file.path === 'fixture-runtime/components/runtime/dist/entry.mjs'));
    assert.ok(composed.manifest.files.some((file) => file.path === 'fixture-runtime/components/runtime/launch.mjs'));

    const namedLock = createLock({ ...initial.lock, picks: [{
      ...withoutRunOutput,
      runOutput: 'compiled',
      outputs: lock.picks[0].outputs,
    }] });
    const namedRequest = createBundleRequest({ ...initial, lock: namedLock, expectedLockDigest: digestLock(namedLock), build: { ...initial.build, installDependencies: false, runTests: false } });
    const namedSources = { ...sources, lockDigest: digestLock(namedLock) };
    const named = await composeBundle({ request: namedRequest, sources: namedSources, outDirectory: path.join(directory, 'named') });
    assert.equal(named.manifest.commands[0].cwd, 'fixture-runtime/components/runtime/dist');

    const missingLock = createLock({ ...initial.lock, picks: [{ ...withoutRunOutput, runOutput: 'missing', outputs: lock.picks[0].outputs }] });
    const missingRequest = createBundleRequest({ ...initial, lock: missingLock, expectedLockDigest: digestLock(missingLock), build: { ...initial.build, installDependencies: false, runTests: false } });
    await assert.rejects(
      () => composeBundle({ request: missingRequest, sources: { ...sources, lockDigest: digestLock(missingLock) }, outDirectory: path.join(directory, 'missing') }),
      (error) => error?.code === 'runtime_output_missing' && /runOutput missing/.test(error.message),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a v1 pick naming one runtime output archives only that output', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-single-output-'));
  try {
    const runtimeRepo = runtimeRepository(directory);
    const initial = runtimeRequest(runtimeRepo, 'bundle.zip');
    const lock = createLock({ ...initial.lock, picks: initial.lock.picks.map((pick) => ({
      ...pick,
      runOutput: 'compiled',
      outputs: [{ name: 'compiled', path: 'dist', required: true, kind: 'runtime' }],
    })) });
    const request = createBundleRequest({
      ...initial,
      lock,
      expectedLockDigest: digestLock(lock),
      build: { ...initial.build, installDependencies: false, runTests: false },
    });
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(lock), sources: [{ pickId: 'runtime', root: runtimeRepo.root }] };
    const composed = await composeBundle({ request, sources, outDirectory: path.join(directory, 'out') });
    const paths = composed.manifest.files.map((file) => file.path);
    assert.ok(paths.includes('fixture-runtime/components/runtime/dist/entry.mjs'));
    assert.equal(paths.some((value) => value.endsWith('/components/runtime/build.mjs')), false);
    assert.equal(paths.some((value) => value.endsWith('/components/runtime/launch.mjs')), false);
    assert.equal(paths.some((value) => value.endsWith('/components/runtime/package.json')), false);
    assert.equal(composed.manifest.commands[0].cwd, 'fixture-runtime/components/runtime/dist');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('verify rejects a runtime archive whose recorded platform differs before extraction', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-platform-'));
  try {
    const runtimeRepo = runtimeRepository(directory);
    const request = runtimeRequest(runtimeRepo, 'bundle.zip');
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'runtime', root: runtimeRepo.root }] };
    const composed = await composeBundle({ request, sources, outDirectory: path.join(directory, 'out') });
    const entries = parseZip(readFileSync(composed.archivePath));
    const manifestEntry = entries.find((entry) => entry.name.endsWith('/manifest.json'));
    const platformEntry = entries.find((entry) => entry.name.endsWith('/runtime-platform.json'));
    assert.ok(manifestEntry && platformEntry);
    const platform = JSON.parse(platformEntry.bytes.toString('utf8'));
    platform.facts.os = platform.facts.os === 'win32' ? 'linux' : 'win32';
    platformEntry.bytes = Buffer.from(canonicalJson(platform), 'utf8');
    const manifest = JSON.parse(manifestEntry.bytes.toString('utf8'));
    const descriptor = manifest.files.find((file) => file.path === platformEntry.name);
    assert.ok(descriptor);
    descriptor.size = platformEntry.bytes.length;
    descriptor.sha256 = digestBytes(platformEntry.bytes);
    manifestEntry.bytes = Buffer.from(canonicalJson(manifest), 'utf8');
    const tampered = path.join(directory, 'platform-mismatch.zip');
    writeFileSync(tampered, writeZip(entries));
    const unpacked = path.join(directory, 'unpacked');
    assert.throws(
      () => verifyArchiveFile({ archivePath: tampered, into: unpacked }),
      (error) => error?.code === 'runtime_platform_mismatch' && /os/.test(error.message) && !existsSync(unpacked),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('compose refuses evidence flags without a manifest representation', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-report-flags-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    const request = requestFor(interfaceRepo, implementationRepo, 'bundle.zip');
    request.output.includeEvidence = true;
    request.expectedLockDigest = digestLock(request.lock);
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    await assert.rejects(
      () => composeBundle({ request, sources, outDirectory: path.join(directory, 'out') }), (error) => error.code === 'not-available-yet' && /evidence archive/.test(error.message));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('compose preserves test runner output as a distinct test-report manifest file', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-test-report-'));
  try {
    const runtimeRepo = runtimeRepository(directory);
    const request = runtimeRequest(runtimeRepo, 'bundle.zip');
    request.output.includeTestReports = true;
    request.expectedLockDigest = digestLock(request.lock);
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'runtime', root: runtimeRepo.root }] };
    const composed = await composeBundle({ request, sources, outDirectory: path.join(directory, 'out') });
    const report = composed.manifest.files.find((file) => file.kind === 'test-report');
    assert.ok(report);
    assert.equal(report.component, 'runtime');
    const entry = parseZip(readFileSync(composed.archivePath)).find((candidate) => candidate.name === report.path);
    assert.ok(entry);
    const value = JSON.parse(entry.bytes.toString('utf8'));
    assert.equal(value.form, 'bitagent.composition.test-report/1');
    assert.equal(value.pickId, 'runtime');
    assert.equal(value.status, 'passed');
    assert.equal(value.counts.total, 1);
    assert.equal(value.counts.passed, 1);
    assert.equal(value.steps.length, 1);
    assert.equal(value.steps[0].status, 'passed');
    assert.equal(typeof value.steps[0].stdout, 'string');
    assert.equal(typeof value.steps[0].stderrDigest, 'string');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('compose preserves safe runtime output symbolic links through archive extraction', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-runtime-symlink-'));
  try {
    const probeTarget = path.join(directory, 'symlink-target');
    const probeLink = path.join(directory, 'symlink-link');
    writeFileSync(probeTarget, 'probe');
    try { symlinkSync('symlink-target', probeLink); } catch { return; }
    const runtimeRepo = runtimeRepository(directory);
    writeFileSync(path.join(runtimeRepo.root, 'build.mjs'), 'import { mkdirSync, symlinkSync, writeFileSync } from "node:fs"; mkdirSync("bin", { recursive: true }); mkdirSync(".bin", { recursive: true }); writeFileSync("bin/entry.mjs", "export const built = true;"); symlinkSync("../bin/entry.mjs", ".bin/link.mjs");');
    execFileSync('git', ['-C', runtimeRepo.root, 'add', 'build.mjs']);
    execFileSync('git', ['-C', runtimeRepo.root, '-c', 'user.name=composition-test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'runtime symlink fixture']);
    runtimeRepo.commit = git(runtimeRepo.root, 'rev-parse', 'HEAD');
    const request = runtimeRequest(runtimeRepo, 'bundle.zip');
    request.lock = createLock({ ...request.lock, picks: request.lock.picks.map((pick) => ({ ...pick, outputs: pick.outputs?.map((output) => ({ ...output, path: '.' })) })) });
    request.expectedLockDigest = digestLock(request.lock);
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'runtime', root: runtimeRepo.root }] };
    const composed = await composeBundle({ request, sources, outDirectory: path.join(directory, 'out') });
    const linkEntry = parseZip(readFileSync(composed.archivePath)).find((entry) => entry.name.endsWith('/components/runtime/.bin/link.mjs'));
    assert.equal(linkEntry.type, 'symlink');
    assert.equal(linkEntry.linkTarget, '../bin/entry.mjs');
    const unpacked = path.join(directory, 'unpacked');
    verifyArchiveFile({ archivePath: composed.archivePath, into: unpacked, expectedBundleDigest: composed.result.archive.sha256 });
    const extractedLink = path.join(unpacked, 'fixture-runtime', 'components', 'runtime', '.bin', 'link.mjs');
    assert.equal(lstatSync(extractedLink).isSymbolicLink(), true);
    assert.equal(readFileSync(extractedLink, 'utf8'), 'export const built = true;');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('compose refuses a runtime symlink that escapes the selected output', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-runtime-symlink-escape-'));
  try {
    const probeTarget = path.join(directory, 'symlink-target');
    const probeLink = path.join(directory, 'symlink-link');
    writeFileSync(probeTarget, 'probe');
    try { symlinkSync('symlink-target', probeLink); } catch { return; }
    const runtimeRepo = runtimeRepository(directory);
    writeFileSync(path.join(runtimeRepo.root, 'build.mjs'), 'import { symlinkSync, writeFileSync } from "node:fs"; writeFileSync("entry.mjs", "export const built = true;"); symlinkSync("..", "link");');
    execFileSync('git', ['-C', runtimeRepo.root, 'add', 'build.mjs']);
    execFileSync('git', ['-C', runtimeRepo.root, '-c', 'user.name=composition-test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'runtime escaping symlink fixture']);
    runtimeRepo.commit = git(runtimeRepo.root, 'rev-parse', 'HEAD');
    const request = runtimeRequest(runtimeRepo, 'bundle.zip');
    request.lock = createLock({ ...request.lock, picks: request.lock.picks.map((pick) => ({ ...pick, outputs: pick.outputs?.map((output) => ({ ...output, path: '.' })) })) });
    request.expectedLockDigest = digestLock(request.lock);
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'runtime', root: runtimeRepo.root }] };
    await assert.rejects(
      () => composeBundle({ request, sources, outDirectory: path.join(directory, 'out') }), (error) => error.code === 'runtime_symlink');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('compose reads committed Git bytes when a Windows checkout uses CRLF', async () => {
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
    const result = await composeBundle({ request, sources, outDirectory: path.join(directory, 'out') });
    const unpacked = path.join(directory, 'unpacked');
    verifyArchiveFile({ archivePath: result.archivePath, into: unpacked, expectedBundleDigest: result.result.archive.sha256 });
    assert.equal(readFileSync(path.join(unpacked, 'fixture-compose', 'components', 'interface', 'src.txt'), 'utf8'), 'alpha\nbeta\n');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('compose refuses a changed or untracked source folder', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-dirty-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    writeFileSync(path.join(implementationRepo.root, 'untracked.txt'), 'dirty');
    const request = requestFor(interfaceRepo, implementationRepo, 'bundle.zip');
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    await assert.rejects(
      () => composeBundle({ request, sources, outDirectory: path.join(directory, 'out') }), /dirty work tree/i);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('compose refuses a tracked source modification with source_dirty', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-tracked-dirty-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    writeFileSync(path.join(implementationRepo.root, 'src.txt'), 'changed after commit');
    const request = requestFor(interfaceRepo, implementationRepo, 'bundle.zip');
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    await assert.rejects(
      () => composeBundle({ request, sources, outDirectory: path.join(directory, 'out') }),
      (error) => error?.code === 'source_dirty' && /pick implementation/i.test(error.message),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('compose refuses a source at the wrong commit with the source error', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-commit-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    const request = replacePickSource(requestFor(interfaceRepo, implementationRepo, 'bundle.zip'), 'implementation', { commit: '0000000000000000000000000000000000000000' });
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    await assert.rejects(
      () => composeBundle({ request, sources, outDirectory: path.join(directory, 'out') }), (error) => error.code === 'source_commit_mismatch');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('compose requires each source declaration and refuses duplicate or missing picks', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-declarations-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    const request = requestFor(interfaceRepo, implementationRepo, 'bundle.zip');
    const lockDigest = digestLock(request.lock);
    const duplicate = { form: 'bitagent.composition.sources/1', lockDigest, sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    await assert.rejects(
      () => composeBundle({ request, sources: duplicate, outDirectory: path.join(directory, 'duplicate') }), (error) => error.code === 'duplicate_entry');
    const missing = { form: 'bitagent.composition.sources/1', lockDigest, sources: [{ pickId: 'interface', root: interfaceRepo.root }] };
    await assert.rejects(
      () => composeBundle({ request, sources: missing, outDirectory: path.join(directory, 'missing') }), (error) => error.code === 'source_selection_invalid');
    rmSync(path.join(implementationRepo.root, 'repository-role.json'));
    const declarations = { form: 'bitagent.composition.sources/1', lockDigest, sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    await assert.rejects(
      () => composeBundle({ request, sources: declarations, outDirectory: path.join(directory, 'declarations') }), (error) => error.code === 'source_dirty');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('compose refuses a runtime pick without a declared runtime output and writes a failed result', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-policy-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    const request = requestFor(interfaceRepo, implementationRepo, 'bundle.zip');
    request.output.mode = 'runtime';
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    const archivePath = path.join(directory, 'out', 'bundle.zip');
    request.output.archivePath = 'bundle.zip';
    await assert.rejects(
      () => composeBundle({ request, sources, outDirectory: path.dirname(archivePath) }), (error) => error.code === 'runtime_output_missing');
    assert.equal(existsSync(archivePath), false);
    const resultPath = archivePath.replace(/\.zip$/i, '.result.json');
    const result = JSON.parse(readFileSync(resultPath, 'utf8'));
    assert.equal(result.form, 'bitagent.composition.bundle-result/1');
    assert.equal(result.status, 'failed');
    assert.equal(result.archive, undefined);
    assert.equal(result.diagnostics[0].code, 'runtime_output_missing');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('compose refuses an explicitly declared empty v1 runtime output by name', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-empty-output-v1-'));
  try {
    const runtimeRepo = runtimeRepository(directory);
    const initial = runtimeRequest(runtimeRepo, 'bundle.zip');
    const lock = createLock({ ...initial.lock, picks: initial.lock.picks.map((pick) => ({
      ...pick,
      outputs: [{ name: 'empty', path: 'empty', required: true, kind: 'runtime' }],
      runOutput: 'empty',
    })) });
    const request = createBundleRequest({
      ...initial,
      lock,
      expectedLockDigest: digestLock(lock),
      build: { ...initial.build, installDependencies: false, runTests: false },
    });
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(lock), sources: [{ pickId: 'runtime', root: runtimeRepo.root }] };
    await assert.rejects(
      () => composeBundle({ request, sources, outDirectory: path.join(directory, 'out') }),
      (error) => error?.code === 'output_empty' && error?.details?.pickId === 'runtime' && error?.details?.output === 'empty',
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('compose excludes ignored files and verify rejects a tampered archive', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-archive-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    writeFileSync(path.join(implementationRepo.root, '.gitignore'), 'ignored.txt\n');
    writeFileSync(path.join(implementationRepo.root, 'ignored.txt'), 'not archived');
    execFileSync('git', ['-C', implementationRepo.root, 'add', '.gitignore']);
    execFileSync('git', ['-C', implementationRepo.root, '-c', 'user.name=composition-test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'ignore generated file']);
    implementationRepo.commit = git(implementationRepo.root, 'rev-parse', 'HEAD');
    const request = requestFor(interfaceRepo, implementationRepo, 'bundle.zip');
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    const composed = await composeBundle({ request, sources, outDirectory: path.join(directory, 'out') });
    const unpacked = path.join(directory, 'unpacked');
    verifyArchiveFile({ archivePath: composed.archivePath, into: unpacked, expectedBundleDigest: composed.result.archive.sha256 });
    assert.equal(existsSync(path.join(unpacked, 'fixture-compose', 'components', 'implementation', 'ignored.txt')), false);
    const tampered = path.join(directory, 'tampered.zip');
    const bytes = Buffer.from(readFileSync(composed.archivePath));
    const payload = bytes.lastIndexOf(Buffer.from('implementation'));
    assert.ok(payload > 0);
    bytes[payload] ^= 0xff;
    writeFileSync(tampered, bytes);
    assert.throws(() => verifyArchiveFile({ archivePath: tampered, into: path.join(directory, 'tampered-out') }), /archive|CRC|central/i);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('verify uses the root manifest when a component also contains manifest.json', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-manifest-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    writeFileSync(path.join(implementationRepo.root, 'manifest.json'), '{"component":true}\n');
    execFileSync('git', ['-C', implementationRepo.root, 'add', 'manifest.json']);
    execFileSync('git', ['-C', implementationRepo.root, '-c', 'user.name=composition-test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'component manifest']);
    implementationRepo.commit = git(implementationRepo.root, 'rev-parse', 'HEAD');
    const request = replacePickSource(requestFor(interfaceRepo, implementationRepo, 'bundle.zip'), 'implementation', { commit: implementationRepo.commit });
    request.output.rootDirectory = 'fixture/deep-compose';
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    const composed = await composeBundle({ request, sources, outDirectory: path.join(directory, 'out') });
    assert.doesNotThrow(() => verifyArchiveFile({ archivePath: composed.archivePath, into: path.join(directory, 'unpacked') }));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('verify rejects a local ZIP header that differs from its central header', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-header-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    const request = requestFor(interfaceRepo, implementationRepo, 'bundle.zip');
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    const composed = await composeBundle({ request, sources, outDirectory: path.join(directory, 'out') });
    const tampered = Buffer.from(readFileSync(composed.archivePath));
    tampered[10] ^= 1;
    const tamperedPath = path.join(directory, 'header-tampered.zip');
    writeFileSync(tamperedPath, tampered);
    assert.throws(() => verifyArchiveFile({ archivePath: tamperedPath, into: path.join(directory, 'unpacked') }), (error) => error.code === 'archive_invalid');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('compose refuses a source folder nested in an enclosing Git worktree', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-nested-git-'));
  try {
    const enclosing = path.join(directory, 'enclosing');
    const nested = path.join(enclosing, 'interface');
    mkdirSync(path.join(nested, '.bitagent'), { recursive: true });
    writeFileSync(path.join(nested, 'repository-role.json'), JSON.stringify({ schema: 'bitspark.repository-role/v1', role: 'interface', serves: [], uses: [] }));
    writeFileSync(path.join(nested, '.bitagent', 'targets.json'), JSON.stringify({ form: 'bitspark.repository-targets/v1', sources: [], targets: { test: { purpose: 'test', commands: { any: ['node', '--version'] } } } }));
    writeFileSync(path.join(nested, 'src.txt'), 'nested');
    execFileSync('git', ['init', '-q', enclosing]);
    execFileSync('git', ['-C', enclosing, 'add', '.']);
    execFileSync('git', ['-C', enclosing, '-c', 'user.name=composition-test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'enclosing']);
    const nestedRepo = { root: nested, commit: git(enclosing, 'rev-parse', 'HEAD') };
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    const request = requestFor(nestedRepo, implementationRepo, 'bundle.zip');
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: nested }, { pickId: 'implementation', root: implementationRepo.root }] };
    await assert.rejects(
      () => composeBundle({ request, sources, outDirectory: path.join(directory, 'out') }), (error) => error.code === 'source_invalid' && /worktree root/i.test(error.message));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('compose refuses disabled source verification switches', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-switches-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    const request = requestFor(interfaceRepo, implementationRepo, 'bundle.zip');
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    const unverified = { ...request, verification: { ...request.verification, verifyGitCommit: false } };
    await assert.rejects(
      () => composeBundle({ request: unverified, sources, outDirectory: path.join(directory, 'unverified') }), (error) => error.code === 'not-available-yet');
    const unclean = { ...request, build: { ...request.build, cleanCheckout: false } };
    await assert.rejects(
      () => composeBundle({ request: unclean, sources, outDirectory: path.join(directory, 'unclean') }), (error) => error.code === 'not-available-yet');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('dirty work trees are refused before invalid declarations', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-order-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    writeFileSync(path.join(implementationRepo.root, 'repository-role.json'), '{ invalid json\n');
    const request = requestFor(interfaceRepo, implementationRepo, 'bundle.zip');
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    await assert.rejects(
      () => composeBundle({ request, sources, outDirectory: path.join(directory, 'out') }), (error) => error.code === 'source_dirty');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('a clean checkout missing targets is refused as a declaration error', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-targets-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    rmSync(path.join(implementationRepo.root, '.bitagent', 'targets.json'));
    execFileSync('git', ['-C', implementationRepo.root, 'add', '-A']);
    execFileSync('git', ['-C', implementationRepo.root, '-c', 'user.name=composition-test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'remove targets']);
    implementationRepo.commit = git(implementationRepo.root, 'rev-parse', 'HEAD');
    const request = replacePickSource(requestFor(interfaceRepo, implementationRepo, 'bundle.zip'), 'implementation', { commit: implementationRepo.commit });
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    await assert.rejects(
      () => composeBundle({ request, sources, outDirectory: path.join(directory, 'out') }), (error) => error.code === 'declaration_invalid');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('component manifest and lock files are not treated as archive roots', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-nested-manifest-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    writeFileSync(path.join(implementationRepo.root, 'manifest.json'), '{"component":true}\n');
    writeFileSync(path.join(implementationRepo.root, 'lock.json'), '{"component":true}\n');
    execFileSync('git', ['-C', implementationRepo.root, 'add', '.']);
    execFileSync('git', ['-C', implementationRepo.root, '-c', 'user.name=composition-test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'component manifest and lock']);
    implementationRepo.commit = git(implementationRepo.root, 'rev-parse', 'HEAD');
    const request = replacePickSource(requestFor(interfaceRepo, implementationRepo, 'bundle.zip'), 'implementation', { commit: implementationRepo.commit });
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    const composed = await composeBundle({ request, sources, outDirectory: path.join(directory, 'out') });
    assert.doesNotThrow(() => verifyArchiveFile({ archivePath: composed.archivePath, into: path.join(directory, 'unpacked') }));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('verify rejects non-canonical local ZIP versions and trailing bytes', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-zip-canonical-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    const request = requestFor(interfaceRepo, implementationRepo, 'bundle.zip');
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    const composed = await composeBundle({ request, sources, outDirectory: path.join(directory, 'out') });
    const changedVersion = Buffer.from(readFileSync(composed.archivePath));
    changedVersion.writeUInt16LE(19, 4);
    const changedVersionPath = path.join(directory, 'version.zip');
    writeFileSync(changedVersionPath, changedVersion);
    assert.throws(() => verifyArchiveFile({ archivePath: changedVersionPath, into: path.join(directory, 'version-out') }), (error) => error.code === 'archive_invalid');
    const trailingPath = path.join(directory, 'trailing.zip');
    writeFileSync(trailingPath, Buffer.concat([readFileSync(composed.archivePath), Buffer.from([0])]))
    assert.throws(() => verifyArchiveFile({ archivePath: trailingPath, into: path.join(directory, 'trailing-out') }), (error) => error.code === 'archive_invalid');
    const endComment = Buffer.from(readFileSync(composed.archivePath));
    endComment.writeUInt16LE(1, endComment.length - 2);
    const endCommentPath = path.join(directory, 'end-comment.zip');
    writeFileSync(endCommentPath, endComment);
    assert.throws(() => verifyArchiveFile({ archivePath: endCommentPath, into: path.join(directory, 'end-comment-out') }), (error) => error.code === 'archive_invalid');
    const centralFields = Buffer.from(readFileSync(composed.archivePath));
    const centralOffset = centralFields.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    assert.ok(centralOffset > 0);
    centralFields.writeUInt16LE(1, centralOffset + 34);
    const centralFieldsPath = path.join(directory, 'central-fields.zip');
    writeFileSync(centralFieldsPath, centralFields);
    assert.throws(() => verifyArchiveFile({ archivePath: centralFieldsPath, into: path.join(directory, 'central-fields-out') }), (error) => error.code === 'archive_invalid');
    const changedLockEntries = parseZip(readFileSync(composed.archivePath)).map((entry) => {
      if (!entry.name.endsWith('/lock.json')) return entry;
      const changedLock = { ...JSON.parse(entry.bytes.toString('utf8')), product: 'changed' };
      delete changedLock.digest;
      return { ...entry, bytes: Buffer.from(JSON.stringify(changedLock)) };
    });
    const changedLockPath = path.join(directory, 'changed-lock.zip');
    writeFileSync(changedLockPath, writeZip(changedLockEntries));
    assert.throws(() => verifyArchiveFile({ archivePath: changedLockPath, into: path.join(directory, 'changed-lock-out') }), (error) => error.code === 'archive_invalid');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('verify rejects missing and extra archive files and unsafe paths', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-archive-boundary-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    const request = requestFor(interfaceRepo, implementationRepo, 'bundle.zip');
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    const composed = await composeBundle({ request, sources, outDirectory: path.join(directory, 'out') });
    const entries = parseZip(readFileSync(composed.archivePath));
    const missing = path.join(directory, 'missing.zip');
    writeFileSync(missing, writeZip(entries.filter((entry) => !entry.name.endsWith('/components/implementation/src.txt'))));
    assert.throws(() => verifyArchiveFile({ archivePath: missing, into: path.join(directory, 'missing-out') }), /missing/i);
    const extra = path.join(directory, 'extra.zip');
    writeFileSync(extra, writeZip([...entries, { name: 'fixture-compose/components/implementation/extra.txt', bytes: Buffer.from('extra'), executable: false }]));
    assert.throws(() => verifyArchiveFile({ archivePath: extra, into: path.join(directory, 'extra-out') }), /undeclared/i);
    const modeTampered = path.join(directory, 'mode-tampered.zip');
    const sourceEntry = entries.find((entry) => entry.name.endsWith('/components/implementation/src.txt'));
    writeFileSync(modeTampered, writeZip(entries.map((entry) => entry === sourceEntry ? { ...entry, executable: !entry.executable } : entry)));
    assert.throws(() => verifyArchiveFile({ archivePath: modeTampered, into: path.join(directory, 'mode-tampered-out') }), /does not match manifest/i);
    assert.throws(() => writeZip([...entries, { name: '../escape.txt', bytes: Buffer.from('escape'), executable: false }]), /unsafe archive path/i);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('compose refuses a committed symbolic link', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-symlink-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    try { symlinkSync('src.txt', path.join(implementationRepo.root, 'link.txt')); } catch { return; }
    execFileSync('git', ['-C', implementationRepo.root, 'add', '-A']);
    execFileSync('git', ['-C', implementationRepo.root, '-c', 'user.name=composition-test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'committed symlink']);
    implementationRepo.commit = git(implementationRepo.root, 'rev-parse', 'HEAD');
    const request = replacePickSource(requestFor(interfaceRepo, implementationRepo, 'bundle.zip'), 'implementation', { commit: implementationRepo.commit });
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    await assert.rejects(
      () => composeBundle({ request, sources, outDirectory: path.join(directory, 'out') }), (error) => error.code === 'source_symlink');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('compose cleans output when archive reopen fails', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-reopen-cleanup-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    const request = requestFor(interfaceRepo, implementationRepo, 'bundle.zip');
    request.verification.maxArchiveBytes = 1;
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    const archivePath = path.join(directory, 'out', 'bundle.zip');
    await assert.rejects(
      () => composeBundle({ request, sources, outDirectory: path.dirname(archivePath) }), /exceeds/i);
    assert.equal(existsSync(archivePath), false);
    assert.equal(existsSync(archivePath.replace(/\.zip$/i, '.result.json')), true);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('compose contains no network, fetch, clone, or install path', async () => {
  const source = readFileSync(new URL('../src/providers/repository-composition.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\b(fetch|clone|install)\s*\(/i);
  assert.doesNotMatch(source, /https?:\/\/|network\s*request/i);
});

test('ZIP writers enforce duplicate paths, resource limits, and stable malformed-input errors', async () => {
  assert.throws(() => writeZip([{ name: 'a', bytes: Buffer.from('one') }, { name: 'a', bytes: Buffer.from('two') }]), (error) => error.code === 'archive_invalid' && /duplicate/i.test(error.message));
  assert.throws(() => writeZip([{ name: 'a', bytes: Buffer.from('too large') }], 0, { maxEntryBytes: 2 }), (error) => error.code === 'archive_invalid' && /size limit/i.test(error.message));
  assert.throws(() => parseZip(Buffer.from('not a zip')), (error) => error.code === 'archive_invalid' && error.name === 'BundleOperationError');
});

test('archive verification checks the file size before reading it', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-archive-stat-limit-'));
  try {
    const archive = path.join(directory, 'oversized.zip');
    writeFileSync(archive, Buffer.from([0]));
    truncateSync(archive, 32);
    assert.throws(
      () => verifyArchiveFile({ archivePath: archive, into: path.join(directory, 'out'), maxArchiveBytes: 16 }),
      (error) => error?.code === 'archive_invalid' && /exceeds/i.test(error.message),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('compose rejects overlapping runtime output selections before archive publication', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-runtime-collision-'));
  try {
    const runtimeRepo = runtimeRepository(directory);
    const initial = runtimeRequest(runtimeRepo, 'bundle.zip');
    const lock = createLock({ ...initial.lock, picks: initial.lock.picks.map((pick) => ({ ...pick, outputs: [
      { name: 'first', path: 'dist', required: true, kind: 'runtime' },
      { name: 'second', path: 'dist/.', required: true, kind: 'runtime' },
    ] })) });
    const request = createBundleRequest({ ...initial, lock, expectedLockDigest: digestLock(lock), build: { ...initial.build, installDependencies: false, runTests: false } });
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(lock), sources: [{ pickId: 'runtime', root: runtimeRepo.root }] };
    await assert.rejects(
      () => composeBundle({ request, sources, outDirectory: path.join(directory, 'out') }), (error) => error.code === 'runtime_output_collision');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('failed compose preserves previously published archive and result bytes', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-publication-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    const request = requestFor(interfaceRepo, implementationRepo, 'bundle.zip');
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: implementationRepo.root }] };
    const outDirectory = path.join(directory, 'out');
    const first = await composeBundle({ request, sources, outDirectory });
    const archiveBefore = readFileSync(first.archivePath);
    const resultBefore = readFileSync(first.resultPath);
    writeFileSync(path.join(implementationRepo.root, 'src.txt'), 'changed after publication');
    await assert.rejects(
      () => composeBundle({ request, sources, outDirectory }), (error) => error.code === 'source_dirty');
    assert.deepEqual(readFileSync(first.archivePath), archiveBefore);
    assert.deepEqual(readFileSync(first.resultPath), resultBefore);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('source declarations cannot alias one canonical directory under different picks', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-source-alias-'));
  try {
    const interfaceRepo = repository(directory, 'interface', 'interface', 'interface');
    const implementationRepo = repository(directory, 'implementation', 'implementation', 'implementation');
    const request = requestFor(interfaceRepo, implementationRepo, 'bundle.zip');
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: interfaceRepo.root }, { pickId: 'implementation', root: interfaceRepo.root }] };
    await assert.rejects(
      () => composeBundle({ request, sources, outDirectory: path.join(directory, 'out') }), (error) => error.code === 'source_selection_invalid' && /canonical/i.test(error.message));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
