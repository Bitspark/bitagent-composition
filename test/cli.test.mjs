import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { contractFixturePath } from './contract-fixtures.mjs';
import test from 'node:test';
import { createBundleRequest, createLock, digestBundleRequest, digestLock, parseJson } from '../src/data/model.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(root, 'bin', 'bitagent-bundle.mjs');
const fixture = (name) => contractFixturePath(name);
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' });
const runWithToolVersion = (version, ...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, BITAGENT_TOOL_VERSION: version } });

function fixtureRepository(parent) {
  const repository = path.join(parent, 'source');
  mkdirSync(path.join(repository, '.bitagent'), { recursive: true });
  writeFileSync(path.join(repository, 'repository-role.json'), JSON.stringify({ schema: 'bitspark.repository-role/v1', role: 'fixture-interface', serves: [], uses: [] }));
  writeFileSync(path.join(repository, '.bitagent', 'targets.json'), JSON.stringify({ form: 'bitspark.repository-targets/v1', sources: [], targets: { install: { purpose: 'build', commands: { any: ['node', '--version'] } }, test: { purpose: 'test', children: ['install', 'test-only'] }, 'test-only': { purpose: 'test', commands: { any: ['node', '--version'] } } } }));
  writeFileSync(path.join(repository, 'source.txt'), 'fixture source\n');
  execFileSync('git', ['init', '-q', repository]);
  execFileSync('git', ['-C', repository, 'add', '.']);
  execFileSync('git', ['-C', repository, '-c', 'user.name=composition-cli-test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture']);
  const commit = execFileSync('git', ['-C', repository, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  return { repository, commit };
}

function cliRequest(source, archivePath) {
  const lock = createLock({ compositionId: 'cli-fixture', family: 'fixture', product: 'fixture', picks: [{ id: 'interface', role: 'fixture-interface', kind: 'interface', version: '1.0.0', exclusive: true, source: { type: 'git', repository: 'fixture/interface', url: 'https://example.invalid/interface.git', commit: source.commit } }], policy: { network: 'off' } });
  return createBundleRequest({ lock, expectedLockDigest: digestLock(lock), output: { archivePath, format: 'zip', mode: 'source', includeEvidence: false, includeTestReports: false, rootDirectory: 'cli-fixture' }, build: { installDependencies: false, runTests: false, failOnTestFailure: true, cleanCheckout: true, cachePolicy: 'disabled', sourceDateEpoch: 0 }, verification: { verifyGitCommit: true, verifyTreeDigest: false, verifyInterfaceClaims: true, reopenArchive: true }, execution: { network: 'off' } });
}

function alignedContractFixture(name, lockDigest) {
  const value = parseJson(readFileSync(fixture(name), 'utf8'));
  if (name === 'valid-manifest.json' || name === 'valid-result.json') value.lockDigest = lockDigest;
  return value;
}

test('lock verify prints the canonical versioned digest', () => {
  const result = run('lock', 'verify', '--file', fixture('valid-lock.json'));
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.form, 'bitagent.composition.lock/1');
  assert.match(output.lockDigest, /^sha256:[0-9a-f]{64}$/);
});

test('CLI refuses an unknown option by name', () => {
  const result = run('plan', '--options', fixture('valid-request.json'), '--pre-archive', 'hook.mjs');
  assert.equal(result.status, 2);
  const output = JSON.parse(result.stdout);
  assert.equal(output.code, 'schema');
  assert.match(output.message, /unknown option --pre-archive/);
});

test('plan is pure and returns deterministic dependency layers', () => {
  const result = run('plan', '--options', fixture('valid-request.json'));
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.deepEqual(output.plan.layers, [['fixture-interface'], ['fixture-implementation'], ['fixture-harness']]);
});

test('compose requires handed-over sources', () => {
  const result = run('compose', '--options', fixture('valid-request.json'));
  assert.equal(result.status, 2);
  const output = JSON.parse(result.stdout);
  assert.equal(output.ok, false);
  assert.equal(output.code, 'schema');
});

test('compose and verify commands print their versioned result forms', () => {
  const directory = mkdtempSync(path.join(root, 'test', '.cli-compose-'));
  try {
    const source = fixtureRepository(directory);
    const request = cliRequest(source, 'bundle.zip');
    const requestFile = path.join(directory, 'request.json');
    const sourcesFile = path.join(directory, 'sources.json');
    const output = path.join(directory, 'out');
    writeFileSync(requestFile, JSON.stringify(request));
    writeFileSync(sourcesFile, JSON.stringify({ form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: source.repository }] }));
    const composed = run('compose', '--options', requestFile, '--sources', sourcesFile, '--out', output);
    assert.equal(composed.status, 0, composed.stderr);
    const result = JSON.parse(composed.stdout);
    assert.equal(result.form, 'bitagent.composition.bundle-result/1');
    assert.equal(result.status, 'succeeded');
    const verified = run('verify', '--archive', path.join(output, 'bundle.zip'), '--into', path.join(directory, 'unpacked'));
    assert.equal(verified.status, 0, verified.stderr);
    const proof = JSON.parse(verified.stdout);
    assert.equal(proof.form, 'bitagent.composition.verified-bundle/1');
    assert.deepEqual(Object.keys(proof).sort(), ['bundleDigest', 'bundleId', 'commands', 'entrypoints', 'form', 'lockDigest', 'manifestDigest', 'requirements'].sort());
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('compose refusal prints its failed bundle result', () => {
  const directory = mkdtempSync(path.join(root, 'test', '.cli-compose-failed-'));
  try {
    const source = fixtureRepository(directory);
    const request = cliRequest(source, 'bundle.zip');
    request.output.mode = 'runtime';
    const lock = createLock({ ...request.lock, picks: request.lock.picks.map((pick) => ({ ...pick, kind: 'implementation' })) });
    request.lock = lock;
    request.expectedLockDigest = digestLock(lock);
    const requestFile = path.join(directory, 'request.json');
    const sourcesFile = path.join(directory, 'sources.json');
    writeFileSync(requestFile, JSON.stringify(request));
    writeFileSync(sourcesFile, JSON.stringify({ form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: source.repository }] }));
    const composed = run('compose', '--options', requestFile, '--sources', sourcesFile, '--out', path.join(directory, 'out'));
    assert.equal(composed.status, 5);
    const result = JSON.parse(composed.stdout);
    assert.equal(result.form, 'bitagent.composition.bundle-result/1');
    assert.equal(result.status, 'failed');
    assert.equal(result.diagnostics[0].code, 'runtime_output_missing');
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('compose maps not-available-yet to its dedicated exit category', () => {
  const directory = mkdtempSync(path.join(root, 'test', '.cli-compose-unavailable-'));
  try {
    const source = fixtureRepository(directory);
    const request = cliRequest(source, 'bundle.zip');
    request.output.includeEvidence = true;
    const requestFile = path.join(directory, 'request.json');
    const sourcesFile = path.join(directory, 'sources.json');
    writeFileSync(requestFile, JSON.stringify(request));
    writeFileSync(sourcesFile, JSON.stringify({ form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: source.repository }] }));
    const composed = run('compose', '--options', requestFile, '--sources', sourcesFile, '--out', path.join(directory, 'out'));
    assert.equal(composed.status, 9, composed.stderr);
    const result = JSON.parse(composed.stdout);
    assert.equal(result.status, 'failed');
    assert.equal(result.diagnostics[0].code, 'not-available-yet');
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('compose records the release tool version supplied by packaging', () => {
  const directory = mkdtempSync(path.join(root, 'test', '.cli-compose-tool-version-'));
  try {
    const source = fixtureRepository(directory);
    const request = cliRequest(source, 'bundle.zip');
    const requestFile = path.join(directory, 'request.json');
    const sourcesFile = path.join(directory, 'sources.json');
    const output = path.join(directory, 'out');
    writeFileSync(requestFile, JSON.stringify(request));
    writeFileSync(sourcesFile, JSON.stringify({ form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: source.repository }] }));
    const composed = runWithToolVersion('9.9.9', 'compose', '--options', requestFile, '--sources', sourcesFile, '--out', output);
    assert.equal(composed.status, 0, composed.stderr);
    const verified = runWithToolVersion('9.9.9', 'verify', '--archive', path.join(output, 'bundle.zip'), '--into', path.join(directory, 'unpacked'));
    assert.equal(verified.status, 0, verified.stderr);
    const manifest = JSON.parse(readFileSync(path.join(directory, 'unpacked', 'cli-fixture', 'manifest.json'), 'utf8'));
    assert.equal(manifest.tool.version, '9.9.9');
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('verify maps expected lock and manifest mismatches to archive refusal exit 7', () => {
  const directory = mkdtempSync(path.join(root, 'test', '.cli-verify-digest-'));
  try {
    const source = fixtureRepository(directory);
    const request = cliRequest(source, 'bundle.zip');
    const requestFile = path.join(directory, 'request.json');
    const sourcesFile = path.join(directory, 'sources.json');
    const output = path.join(directory, 'out');
    writeFileSync(requestFile, JSON.stringify(request));
    writeFileSync(sourcesFile, JSON.stringify({ form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: source.repository }] }));
    assert.equal(run('compose', '--options', requestFile, '--sources', sourcesFile, '--out', output).status, 0);
    const rejectedLock = run('verify', '--archive', path.join(output, 'bundle.zip'), '--into', path.join(directory, 'lock-out'), '--expect-lock-digest', `sha256:${'0'.repeat(64)}`);
    assert.equal(rejectedLock.status, 7, rejectedLock.stderr);
    assert.equal(JSON.parse(rejectedLock.stdout).code, 'archive');
    const rejectedManifest = run('verify', '--archive', path.join(output, 'bundle.zip'), '--into', path.join(directory, 'manifest-out'), '--expect-manifest-digest', `sha256:${'0'.repeat(64)}`);
    assert.equal(rejectedManifest.status, 7, rejectedManifest.stderr);
    assert.equal(JSON.parse(rejectedManifest.stdout).code, 'archive');
  } finally { rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('compose maps a committed symbolic link to output refusal exit 5', () => {
  const directory = mkdtempSync(path.join(root, 'test', '.cli-symlink-'));
  try {
    const source = fixtureRepository(directory);
    try { symlinkSync('source.txt', path.join(source.repository, 'link.txt')); } catch { return; }
    execFileSync('git', ['-C', source.repository, 'add', '-A']);
    execFileSync('git', ['-C', source.repository, '-c', 'user.name=composition-cli-test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'symlink']);
    source.commit = execFileSync('git', ['-C', source.repository, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const request = cliRequest(source, 'bundle.zip');
    const requestFile = path.join(directory, 'request.json');
    const sourcesFile = path.join(directory, 'sources.json');
    writeFileSync(requestFile, JSON.stringify(request));
    writeFileSync(sourcesFile, JSON.stringify({ form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'interface', root: source.repository }] }));
    const result = run('compose', '--options', requestFile, '--sources', sourcesFile, '--out', path.join(directory, 'out'));
    assert.equal(result.status, 5, result.stderr);
    assert.equal(JSON.parse(result.stdout).diagnostics[0].code, 'source_symlink');
  } finally { rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('verify binds a result requestDigest when a request is supplied', () => {
  const directory = mkdtempSync(path.join(root, 'test', '.verify-'));
  try {
    const request = parseJson(readFileSync(fixture('valid-request.json'), 'utf8'));
    const lockDigest = digestLock(request.lock);
    const manifest = alignedContractFixture('valid-manifest.json', lockDigest);
    const result = alignedContractFixture('valid-result.json', lockDigest);
    result.requestDigest = digestBundleRequest(request);
    const requestFile = path.join(directory, 'request.json');
    const manifestFile = path.join(directory, 'manifest.json');
    const resultFile = path.join(directory, 'result.json');
    writeFileSync(requestFile, JSON.stringify(request));
    writeFileSync(manifestFile, JSON.stringify(manifest));
    writeFileSync(resultFile, JSON.stringify(result));
    const verified = run('verify', '--manifest', manifestFile, '--result', resultFile, '--request', requestFile);
    assert.equal(verified.status, 0, verified.stderr);
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('verify rejects a request whose lock identity differs from the manifest', () => {
  const directory = mkdtempSync(path.join(root, 'test', '.verify-'));
  try {
    const request = parseJson(readFileSync(fixture('valid-request.json'), 'utf8'));
    const baseRequest = parseJson(readFileSync(fixture('valid-request.json'), 'utf8'));
    const baseLockDigest = digestLock(baseRequest.lock);
    const manifest = alignedContractFixture('valid-manifest.json', baseLockDigest);
    const result = alignedContractFixture('valid-result.json', digestLock(request.lock));
    request.lock.compositionId = 'different-composition';
    result.requestDigest = digestBundleRequest(request);
    const requestFile = path.join(directory, 'request.json');
    const manifestFile = path.join(directory, 'manifest.json');
    const resultFile = path.join(directory, 'result.json');
    writeFileSync(requestFile, JSON.stringify(request));
    writeFileSync(manifestFile, JSON.stringify(manifest));
    writeFileSync(resultFile, JSON.stringify(result));
    const rejected = run('verify', '--manifest', manifestFile, '--result', resultFile, '--request', requestFile);
    assert.notEqual(rejected.status, 0);
    assert.equal(JSON.parse(rejected.stdout).code, 'identity_mismatch');
    assert.match(rejected.stderr, /lockDigest/i);

    const compositionManifest = alignedContractFixture('valid-manifest.json', baseLockDigest);
    compositionManifest.compositionId = 'different-composition';
    const compositionResult = alignedContractFixture('valid-result.json', baseLockDigest);
    writeFileSync(manifestFile, JSON.stringify(compositionManifest));
    writeFileSync(resultFile, JSON.stringify(compositionResult));
    const compositionRejected = run('verify', '--manifest', manifestFile, '--result', resultFile, '--request', fixture('valid-request.json'));
    assert.notEqual(compositionRejected.status, 0);
    assert.equal(JSON.parse(compositionRejected.stdout).code, 'identity_mismatch');
    assert.match(compositionRejected.stderr, /compositionId/i);
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('verify rejects a result requestDigest mismatch', () => {
  const directory = mkdtempSync(path.join(root, 'test', '.verify-'));
  try {
    const request = parseJson(readFileSync(fixture('valid-request.json'), 'utf8'));
    const lockDigest = digestLock(request.lock);
    const manifest = alignedContractFixture('valid-manifest.json', lockDigest);
    const result = alignedContractFixture('valid-result.json', lockDigest);
    result.requestDigest = 'sha256:0000000000000000000000000000000000000000000000000000000000000000';
    const requestFile = path.join(directory, 'request.json');
    const manifestFile = path.join(directory, 'manifest.json');
    const resultFile = path.join(directory, 'result.json');
    writeFileSync(requestFile, JSON.stringify(request));
    writeFileSync(manifestFile, JSON.stringify(manifest));
    writeFileSync(resultFile, JSON.stringify(result));
    const rejected = run('verify', '--manifest', manifestFile, '--result', resultFile, '--request', requestFile);
    assert.notEqual(rejected.status, 0);
    assert.equal(JSON.parse(rejected.stdout).code, 'identity_mismatch');
    assert.match(rejected.stderr, /requestDigest/i);
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
