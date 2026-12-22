import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  RegisteredDataPackRegistry,
  bundleDeclarationV2Form,
  bundleMaterializedV2Form,
  bundleManifestV2Form,
  verifyBundleManifestV2,
  composeBundleV2Archive,
  verifyBundleV2Archive,
  verifyBundleKindImplementationDigest,
} from '../src/v2/index.mjs';

const digest = (letter) => `sha256:${letter.repeat(64)}`;
const contract = (kind) => ({ form: 'bitspark.bundle-kind-contract/1', kind, logical: { ports: {}, unknownPorts: 'allow' }, materialized: { ports: {}, unknownPorts: 'allow' } });
const registration = (name, letter = 'a') => ({ form: 'bitspark.bundle-kind-registration/2', name, version: '2.0.0', digest: digest(letter), contract: { name: 'bitspark.bundle-kind-contract', version: '1.0.0' }, capabilities: [] });
const declaration = (kind, facts = [], slots = {}) => ({ form: bundleDeclarationV2Form, kind, facts, slots });

function codec() {
  return {
    createComposeContext: () => undefined,
    compose: (node) => ({ kind: node.kind, facts: node.facts, slots: node.slots }),
    createDecomposeContext: () => undefined,
    decompose: (node) => ({ kind: node.kind, facts: node.facts, slots: node.slots }),
  };
}

test('v2 registry composes and decomposes recursive versioned packs', async () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration('consumer.v2.leaf/2'), codec(), contract('consumer.v2.leaf/2'));
  registry.register(registration('consumer.v2.group/2', 'b'), codec(), contract('consumer.v2.group/2'));
  const input = declaration('consumer.v2.group/2', [['name', 'root']], { members: [declaration('consumer.v2.leaf/2', [['name', 'child']])] });
  const output = await registry.compose(input);
  assert.equal(output.form, bundleMaterializedV2Form);
  assert.equal(output.slots.members[0].form, bundleMaterializedV2Form);
  assert.deepEqual(await registry.decompose(output), input);
  registry.close();
});

test('v2 lock identity includes registered implementation identities and open manifest kinds', () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration('consumer.v2.file/2'), codec(), contract('consumer.v2.file/2'));
  const input = declaration('consumer.v2.file/2', [['path', 'run.sh']]);
  const lock = registry.createLock(input);
  assert.equal(lock.root, registry.hash(input));
  assert.equal(lock.kinds[0].digest, digest('a'));
  const manifest = registry.createManifest({ lock, root: lock.root, files: [{ path: 'run.sh', size: 1, sha256: digest('c'), producer: { kind: 'consumer.v2.file/2', path: [] }, origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'def456' }, type: 'file', executable: true }] });
  assert.equal(manifest.form, bundleManifestV2Form);
  assert.equal(manifest.files[0].kind, 'consumer.v2.file/2');
  registry.close();
});

test('v2 manifests record ordered registered steps and their kind identities', () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration('consumer.v2.file/2'), codec(), contract('consumer.v2.file/2'));
  registry.register(registration('consumer.v2.install/2', 'b'), codec(), contract('consumer.v2.install/2'));
  registry.register(registration('consumer.v2.test/2', 'c'), codec(), contract('consumer.v2.test/2'));
  const input = declaration('consumer.v2.file/2', [['path', 'run.sh']]);
  const lock = registry.createLock(input);
  const manifest = registry.createManifest({
    lock,
    root: lock.root,
    steps: [
      { name: 'install', kind: 'consumer.v2.install/2' },
      { name: 'test', kind: 'consumer.v2.test/2' },
    ],
  });
  assert.deepEqual(manifest.steps, [
    { name: 'install', kind: 'consumer.v2.install/2', evidence: { credential: 'unknown', addresses: { status: 'unknown', values: [] } } },
    { name: 'test', kind: 'consumer.v2.test/2', evidence: { credential: 'unknown', addresses: { status: 'unknown', values: [] } } },
  ]);
  assert.deepEqual(manifest.kinds.map((kind) => kind.name), [
    'consumer.v2.file/2',
    'consumer.v2.install/2',
    'consumer.v2.test/2',
  ]);
  assert.deepEqual(verifyBundleManifestV2(manifest, {}), manifest);
  assert.throws(() => registry.createManifest({ lock, root: lock.root, steps: [{ name: 'install', kind: 'consumer.v2.install/2' }, { name: 'install', kind: 'consumer.v2.test/2' }] }), /duplicate name/);
  assert.throws(() => registry.createManifest({ lock, root: lock.root, steps: [{ name: 'unknown', kind: 'consumer.v2.unknown/2' }] }), /unregistered kind/);
  registry.close();
});

test('v2 manifest records committed and step file origins and rejects unlisted step origins', () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration('consumer.v2.file/2'), codec(), contract('consumer.v2.file/2'));
  const lock = registry.createLock(declaration('consumer.v2.file/2'));
  const aBytes = Buffer.from('a');
  const bBytes = Buffer.from('b');
  const byteDigest = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  const manifest = registry.createManifest({
    lock,
    root: lock.root,
    steps: [{ name: 'build', kind: 'consumer.v2.file/2' }],
    files: [
      { path: 'a.txt', size: 1, sha256: byteDigest(aBytes), producer: { kind: 'consumer.v2.file/2', path: [] }, origin: { type: 'committed', pick: 'source', commit: 'abc123', blob: 'blob123' }, type: 'file', executable: false },
      { path: 'b.txt', size: 1, sha256: byteDigest(bBytes), producer: { kind: 'consumer.v2.file/2', path: [] }, origin: { type: 'step', name: 'build', kind: 'consumer.v2.file/2' }, type: 'file', executable: false },
    ],
  });
  assert.equal(manifest.files[0].origin.type, 'committed');
  assert.equal(manifest.files[1].origin.type, 'step');
  assert.doesNotThrow(() => verifyBundleManifestV2(manifest, { 'a.txt': { bytes: aBytes }, 'b.txt': { bytes: bBytes } }));
  assert.throws(() => verifyBundleManifestV2({ ...manifest, files: [manifest.files[0], { ...manifest.files[1], origin: { type: 'step', name: 'other', kind: 'consumer.v2.file/2' } }] }, { 'a.txt': { bytes: aBytes }, 'b.txt': { bytes: bBytes } }), /step origin/);
  registry.close();
});

test('v2 manifest verification rejects a step whose kind is not listed', () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration('consumer.v2.file/2'), codec(), contract('consumer.v2.file/2'));
  const input = declaration('consumer.v2.file/2');
  const lock = registry.createLock(input);
  const manifest = registry.createManifest({ lock, root: lock.root });
  assert.throws(() => verifyBundleManifestV2({ ...manifest, steps: [{ name: 'run', kind: 'consumer.v2.other/2' }] }, {}), /absent from manifest kinds/);
  registry.close();
});

test('v2 identity records only kinds used by the root recipe', () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration('consumer.v2.used/2', 'a'), codec(), contract('consumer.v2.used/2'));
  const input = declaration('consumer.v2.used/2');
  const before = registry.hash(input);
  registry.register(registration('consumer.v2.unused/2', 'b'), codec(), contract('consumer.v2.unused/2'));
  assert.equal(registry.hash(input), before);
  assert.deepEqual(registry.createLock(input).kinds.map((kind) => kind.name), ['consumer.v2.used/2']);
  registry.close();
});

test('kind implementation digests are explicit claims and can be checked against trusted artifact metadata', () => {
  const registrationValue = registration('consumer.v2.claimed/2', 'a');
  const checked = verifyBundleKindImplementationDigest(registrationValue, digest('a'));
  assert.equal(checked.digest, digest('a'));
  assert.throws(() => verifyBundleKindImplementationDigest(registrationValue, digest('b')), (error) => error.code === 'kind_digest_mismatch');

  const registry = new RegisteredDataPackRegistry();
  assert.throws(() => registry.register(registrationValue, codec(), contract('consumer.v2.claimed/2'), { implementationDigest: digest('b') }), (error) => error.code === 'kind_digest_mismatch');
  registry.register(registrationValue, codec(), contract('consumer.v2.claimed/2'), { implementationDigest: digest('a') });
  registry.close();
});

test('v2 registry rejects a declaration cycle before invoking codecs', async () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration('consumer.v2.cycle/2'), codec(), contract('consumer.v2.cycle/2'));
  const input = declaration('consumer.v2.cycle/2');
  input.slots.self = [input];
  await assert.rejects(registry.compose(input), (error) => error.code === 'bundle_cycle');
  registry.close();
});

test('v2 manifest verification preserves extension file kinds without producer codecs', () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration('consumer.v2.file/2'), codec(), contract('consumer.v2.file/2'));
  const input = declaration('consumer.v2.file/2', [['path', 'run.sh']]);
  const lock = registry.createLock(input);
  const bytes = Buffer.from('#!/bin/sh\n');
  const manifest = registry.createManifest({ lock, root: lock.root, files: [{ path: 'run.sh', size: bytes.length, sha256: `sha256:${'a'.repeat(64)}`, producer: { kind: 'consumer.v2.file/2', path: [] }, origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'def456' }, type: 'file', executable: true }] });
  assert.throws(() => verifyBundleManifestV2(manifest, { 'run.sh': { bytes, executable: true } }), /differs/);
  const actual = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  const checked = verifyBundleManifestV2({ ...manifest, files: [{ ...manifest.files[0], sha256: actual }] }, { 'run.sh': { bytes, executable: true } });
  assert.equal(checked.files[0].kind, 'consumer.v2.file/2');
  registry.close();
});

test('v2 archive is deterministic, runs a pre-archive refusal, and verifies without codecs', async () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration('consumer.v2.file/2'), codec(), contract('consumer.v2.file/2'));
  const input = declaration('consumer.v2.file/2', [['path', 'run.sh']]);
  const directory = mkdtempSync(path.join(os.tmpdir(), 'v2-archive-'));
  try {
    let postRan = false;
    const result = await composeBundleV2Archive({
      declaration: input,
      registry,
      outDirectory: directory,
      files: [{ path: 'run.sh', bytes: Buffer.from('run\n'), producer: [], origin: { type: 'step', name: 'verify', kind: 'consumer.v2.file/2' }, executable: true }],
      commands: [{ name: 'verify', argv: ['node', 'verify.mjs'] }],
      requirements: { facts: [{ name: 'node', equals: '24' }] },
      metadata: { tool: { name: 'fixture', version: '1.0.0' } },
      steps: [{ name: 'verify', kind: 'consumer.v2.file/2' }],
      preArchive: ({ files }) => assert.equal(files[0].path, 'run.sh'),
      postArchive: ({ archivePath }) => { postRan = archivePath.endsWith('bundle.zip'); },
    });
    assert.equal(postRan, true);
    const checked = verifyBundleV2Archive({ archivePath: result.archivePath });
    assert.equal(checked.manifest.files[0].kind, 'consumer.v2.file/2');
    assert.deepEqual(checked.manifest.commands, [{ name: 'verify', argv: ['node', 'verify.mjs'] }]);
    assert.deepEqual(checked.manifest.requirements, { facts: [{ name: 'node', equals: '24' }] });
    assert.deepEqual(checked.manifest.metadata, { tool: { name: 'fixture', version: '1.0.0' } });
    assert.deepEqual(checked.manifest.steps, [{ name: 'verify', kind: 'consumer.v2.file/2', evidence: { credential: 'unknown', addresses: { status: 'unknown', values: [] } } }]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
    registry.close();
  }
});

test('v2 post-archive refusal removes the newly published archive', async () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration('consumer.v2.file/2'), codec(), contract('consumer.v2.file/2'));
  const directory = mkdtempSync(path.join(os.tmpdir(), 'v2-archive-post-failure-'));
  const archivePath = path.join(directory, 'bundle.zip');
  try {
    await assert.rejects(composeBundleV2Archive({
      declaration: declaration('consumer.v2.file/2', [['path', 'run.sh']]),
      registry,
      outDirectory: directory,
      files: [{ path: 'run.sh', bytes: Buffer.from('run\n'), producer: [], origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'def456' }, executable: true }],
      postArchive: () => { throw Object.assign(new Error('post step refused'), { code: 'post_refused' }); },
    }), (error) => error?.code === 'post_refused');
    assert.equal(existsSync(archivePath), false);
    assert.deepEqual(readdirSync(directory), []);
  } finally {
    rmSync(directory, { recursive: true, force: true });
    registry.close();
  }
});

test('v2 archives preserve caller-declared symbolic links as links', async () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration('consumer.v2.link/2'), codec(), contract('consumer.v2.link/2'));
  const directory = mkdtempSync(path.join(os.tmpdir(), 'v2-archive-link-'));
  try {
    const result = await composeBundleV2Archive({
      declaration: declaration('consumer.v2.link/2'),
      registry,
      outDirectory: directory,
      files: [{ path: 'bin/current', bytes: Buffer.from('ignored'), type: 'symlink', target: 'release/run', producer: [], origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'def456' } }],
    });
    const checked = verifyBundleV2Archive({ archivePath: result.archivePath });
    assert.equal(checked.files[0].type, 'symlink');
    assert.equal(checked.files[0].linkTarget, 'release/run');
    assert.equal(checked.manifest.files[0].type, 'symlink');
    assert.equal(checked.manifest.files[0].target, 'release/run');
  } finally {
    rmSync(directory, { recursive: true, force: true });
    registry.close();
  }
});
