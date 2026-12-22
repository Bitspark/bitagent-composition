import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  RegisteredDataPackRegistry,
  bundleDeclarationV2Form,
  bundleMaterializedV2Form,
  composeBundleV2Archive,
  verifyBundleV2PostArchiveResult,
} from '../src/v2/index.mjs';

const digest = (letter) => `sha256:${letter.repeat(64)}`;
const contract = (kind) => ({ form: 'bitspark.bundle-kind-contract/1', kind, logical: { ports: {}, unknownPorts: 'allow' }, materialized: { ports: {}, unknownPorts: 'allow' } });
const registration = { form: 'bitspark.bundle-kind-registration/2', name: 'consumer.post-result/2', version: '2.0.0', digest: digest('a'), contract: { name: 'bitspark.bundle-kind-contract', version: '1.0.0' }, capabilities: [] };
const declaration = { form: bundleDeclarationV2Form, kind: registration.name, facts: [['name', 'archive']], slots: {} };

function codec() {
  return {
    createComposeContext: () => undefined,
    compose: (node) => ({ kind: node.kind, facts: node.facts, slots: node.slots }),
    createDecomposeContext: () => undefined,
    decompose: (node) => ({ kind: node.kind, facts: node.facts, slots: node.slots }),
  };
}

test('post-archive registered result is persisted and bound to the archive digest', async () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration, codec(), contract(registration.name));
  const directory = mkdtempSync(path.join(os.tmpdir(), 'v2-post-result-'));
  try {
    let callbackDigest;
    const composed = await composeBundleV2Archive({
      declaration,
      registry,
      outDirectory: directory,
      files: [{ path: 'payload.txt', bytes: Buffer.from('ok\n'), producer: [], origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'def456' } }],
      postArchive: ({ bundleDigest }) => {
        callbackDigest = bundleDigest;
        return { form: bundleMaterializedV2Form, kind: registration.name, facts: [['status', 'checked']], slots: {} };
      },
    });
    assert.equal(callbackDigest, composed.bundleDigest);
    assert.equal(typeof composed.postArchiveResultPath, 'string');
    assert.equal(composed.postArchiveResult.archiveDigest, composed.bundleDigest);
    const checked = verifyBundleV2PostArchiveResult({ resultPath: composed.postArchiveResultPath, expectedArchiveDigest: composed.bundleDigest, registry });
    assert.equal(checked.resultDigest, composed.postArchiveResult.resultDigest);
    assert.deepEqual(checked.result.facts, [['status', 'checked']]);
    const stored = JSON.parse(readFileSync(composed.postArchiveResultPath, 'utf8'));
    assert.equal(stored.archiveDigest, composed.bundleDigest);
    assert.equal(stored.result.kind, registration.name);
  } finally {
    registry.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('post-archive result verifier rejects an archive digest mismatch and tampering', async () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration, codec(), contract(registration.name));
  const directory = mkdtempSync(path.join(os.tmpdir(), 'v2-post-result-tamper-'));
  try {
    const composed = await composeBundleV2Archive({
      declaration,
      registry,
      outDirectory: directory,
      files: [{ path: 'payload.txt', bytes: Buffer.from('ok\n'), producer: [], origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'def456' } }],
      postArchive: () => ({ form: bundleMaterializedV2Form, kind: registration.name, facts: [['status', 'checked']], slots: {} }),
    });
    assert.throws(() => verifyBundleV2PostArchiveResult({ resultPath: composed.postArchiveResultPath, expectedArchiveDigest: digest('b'), registry }), /archive digest differs/);
    const tampered = JSON.parse(readFileSync(composed.postArchiveResultPath, 'utf8'));
    tampered.result.facts = [['status', 'tampered']];
    writeFileSync(composed.postArchiveResultPath, `${JSON.stringify(tampered)}\n`);
    assert.throws(() => verifyBundleV2PostArchiveResult({ resultPath: composed.postArchiveResultPath, registry }), /canonical JSON|digest differs/);
  } finally {
    registry.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
