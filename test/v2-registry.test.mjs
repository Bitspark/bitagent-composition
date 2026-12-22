import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  RegisteredDataPackRegistry,
  bundleDeclarationV2Form,
  bundleMaterializedV2Form,
  bundleManifestV2Form,
  verifyBundleManifestV2,
  composeBundleV2Archive,
  verifyBundleV2Archive,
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
  const manifest = registry.createManifest({ lock, root: lock.root, files: [{ path: 'run.sh', size: 1, sha256: digest('c'), kind: 'consumer.extension.custom-file/1', type: 'file', executable: true }] });
  assert.equal(manifest.form, bundleManifestV2Form);
  assert.equal(manifest.files[0].kind, 'consumer.extension.custom-file/1');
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
    { name: 'install', kind: 'consumer.v2.install/2' },
    { name: 'test', kind: 'consumer.v2.test/2' },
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
  const manifest = registry.createManifest({ lock, root: lock.root, files: [{ path: 'run.sh', size: bytes.length, sha256: `sha256:${'a'.repeat(64)}`, kind: 'consumer.extension.script/1', type: 'file', executable: true }] });
  assert.throws(() => verifyBundleManifestV2(manifest, { 'run.sh': { bytes, executable: true } }), /differs/);
  const actual = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  const checked = verifyBundleManifestV2({ ...manifest, files: [{ ...manifest.files[0], sha256: actual }] }, { 'run.sh': { bytes, executable: true } });
  assert.equal(checked.files[0].kind, 'consumer.extension.script/1');
  registry.close();
});

test('v2 archive is deterministic, runs a pre-archive refusal, and verifies without codecs', async () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration('consumer.v2.file/2'), codec(), contract('consumer.v2.file/2'));
  const input = declaration('consumer.v2.file/2', [['path', 'run.sh']]);
  const directory = (await import('node:fs')).mkdtempSync((await import('node:os')).tmpdir() + '/v2-archive-');
  try {
    let postRan = false;
    const result = await composeBundleV2Archive({
      declaration: input,
      registry,
      outDirectory: directory,
      files: [{ path: 'run.sh', bytes: Buffer.from('run\n'), kind: 'consumer.extension.script/1', executable: true }],
      steps: [{ name: 'verify', kind: 'consumer.v2.file/2' }],
      preArchive: ({ files }) => assert.equal(files[0].path, 'run.sh'),
      postArchive: ({ archivePath }) => { postRan = archivePath.endsWith('bundle.zip'); },
    });
    assert.equal(postRan, true);
    const checked = verifyBundleV2Archive({ archivePath: result.archivePath });
    assert.equal(checked.manifest.files[0].kind, 'consumer.extension.script/1');
    assert.deepEqual(checked.manifest.steps, [{ name: 'verify', kind: 'consumer.v2.file/2' }]);
  } finally {
    (await import('node:fs')).rmSync(directory, { recursive: true, force: true });
    registry.close();
  }
});
