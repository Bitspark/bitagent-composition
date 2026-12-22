import assert from 'node:assert/strict';
import test from 'node:test';
import { RegisteredDataPackRegistry, bundleDeclarationV2Form } from '../src/v2/index.mjs';

const digest = 'sha256:' + 'b'.repeat(64);
const registration = { form: 'bitspark.bundle-kind-registration/2', name: 'issue9.need14.root/2', version: '2.0.0', digest, contract: { name: 'bitspark.bundle-kind-contract', version: '1.0.0' }, capabilities: [] };
const contract = { form: 'bitspark.bundle-kind-contract/1', kind: registration.name, logical: { ports: {}, unknownPorts: 'allow' }, materialized: { ports: {}, unknownPorts: 'allow' } };
const codec = { createComposeContext: () => undefined, compose: (node) => ({ kind: node.kind, facts: node.facts, slots: node.slots }), createDecomposeContext: () => undefined, decompose: (node) => ({ kind: node.kind, facts: node.facts, slots: node.slots }) };

test('registered manifests record installed package identity and owned files', () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration, codec, contract);
  try {
    const declaration = { form: bundleDeclarationV2Form, kind: registration.name, facts: [], slots: {} };
    const lock = registry.createLock(declaration);
    const manifest = registry.createManifest({ lock, root: lock.root, files: [{ path: 'node_modules/acme/index.js', size: 2, sha256: digest, producer: { kind: registration.name, path: [] }, origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'def456' }, type: 'file', executable: false }], packages: [{ address: 'npm:acme@1.2.3', name: 'acme', version: '1.2.3', integrity: 'sha512-example', files: ['node_modules/acme/index.js'] }] });
    assert.deepEqual(manifest.packages[0], { address: 'npm:acme@1.2.3', name: 'acme', version: '1.2.3', integrity: 'sha512-example', files: ['node_modules/acme/index.js'] });
  } finally { registry.close(); }
});

test('package ownership refuses an unmanifested or multiply owned file', () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration, codec, contract);
  try {
    const declaration = { form: bundleDeclarationV2Form, kind: registration.name, facts: [], slots: {} };
    const lock = registry.createLock(declaration);
    const file = { path: 'out.js', size: 1, sha256: digest, producer: { kind: registration.name, path: [] }, origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'def456' }, type: 'file', executable: false };
    assert.throws(() => registry.createManifest({ lock, root: lock.root, files: [file], packages: [{ address: 'npm:a@1', name: 'a', version: '1', integrity: 'x', files: ['missing.js'] }] }), /unknown file/);
    assert.throws(() => registry.createManifest({ lock, root: lock.root, files: [file], packages: [{ address: 'npm:a@1', name: 'a', version: '1', integrity: 'x', files: ['out.js'] }, { address: 'npm:b@1', name: 'b', version: '1', integrity: 'y', files: ['out.js'] }] }), /assigned to packages/);
  } finally { registry.close(); }
});
