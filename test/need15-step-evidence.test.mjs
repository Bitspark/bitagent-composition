import assert from 'node:assert/strict';
import test from 'node:test';
import { RegisteredDataPackRegistry, verifyBundleManifestV2 } from '../src/v2/index.mjs';

const digest = (letter) => `sha256:${letter.repeat(64)}`;
const registration = (name, letter = 'a') => ({ form: 'bitspark.bundle-kind-registration/2', name, version: '2.0.0', digest: digest(letter), contract: { name: 'bitspark.bundle-kind-contract', version: '1.0.0' }, capabilities: [] });
const contract = (kind) => ({ form: 'bitspark.bundle-kind-contract/1', kind, logical: { ports: {}, unknownPorts: 'allow' }, materialized: { ports: {}, unknownPorts: 'allow' } });
const codec = () => ({ createComposeContext: () => undefined, compose: (node) => ({ kind: node.kind, facts: node.facts, slots: node.slots }), createDecomposeContext: () => undefined, decompose: (node) => ({ kind: node.kind, facts: node.facts, slots: node.slots }) });

test('v2 step evidence records credential use and canonical reached addresses', () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration('consumer.v2.root/2'), codec(), contract('consumer.v2.root/2'));
  registry.register(registration('consumer.v2.install/2', 'b'), codec(), contract('consumer.v2.install/2'));
  const root = { form: 'bitspark.bundle-declaration/2', kind: 'consumer.v2.root/2', facts: [], slots: {} };
  const lock = registry.createLock(root);
  const manifest = registry.createManifest({
    lock,
    root: lock.root,
    steps: [
      { name: 'install', kind: 'consumer.v2.install/2', evidence: { credential: 'used', addresses: { status: 'known', values: ['https://registry.example/a', 'https://registry.example/a', 'https://registry.example/b'] } } },
      { name: 'test', kind: 'consumer.v2.install/2', evidence: { credential: 'not-used', addresses: { status: 'known', values: [] } } },
      { name: 'audit', kind: 'consumer.v2.install/2', evidence: { credential: 'unknown', addresses: { status: 'unknown', values: [] } } },
    ],
  });
  assert.deepEqual(manifest.steps, [
    { name: 'install', kind: 'consumer.v2.install/2', evidence: { credential: 'used', addresses: { status: 'known', values: ['https://registry.example/a', 'https://registry.example/b'] } } },
    { name: 'test', kind: 'consumer.v2.install/2', evidence: { credential: 'not-used', addresses: { status: 'known', values: [] } } },
    { name: 'audit', kind: 'consumer.v2.install/2', evidence: { credential: 'unknown', addresses: { status: 'unknown', values: [] } } },
  ]);
  assert.deepEqual(verifyBundleManifestV2(manifest, {}), manifest);
  registry.close();
});

test('v2 step evidence rejects credential material and malformed states', () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration('consumer.v2.root/2'), codec(), contract('consumer.v2.root/2'));
  const root = { form: 'bitspark.bundle-declaration/2', kind: 'consumer.v2.root/2', facts: [], slots: {} };
  const lock = registry.createLock(root);
  assert.throws(() => registry.createManifest({ lock, root: lock.root, steps: [{ name: 'run', kind: 'consumer.v2.root/2', evidence: { credential: 'secret-token', addresses: { status: 'unknown', values: [] } } }] }), /credential must be used, not-used, or unknown/);
  assert.throws(() => registry.createManifest({ lock, root: lock.root, steps: [{ name: 'run', kind: 'consumer.v2.root/2', evidence: { credential: 'used', addresses: { status: 'known', values: ['bad\u0000address'] } } }] }), /control characters/);
  assert.throws(() => registry.createManifest({ lock, root: lock.root, steps: [{ name: 'run', kind: 'consumer.v2.root/2', evidence: { credential: 'unknown', addresses: { status: 'unknown', values: ['https://example.invalid'] } } }] }), /must be empty when status is unknown/);
  registry.close();
});
