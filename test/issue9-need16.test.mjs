import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { composeBundleV2Archive, verifyBundleV2Archive, RegisteredDataPackRegistry, bundleDeclarationV2Form } from '../src/v2/index.mjs';
import { parseZip, writeZip } from '../src/providers/zip-format.mjs';

const digest = 'sha256:' + 'a'.repeat(64);
const registration = { form: 'bitspark.bundle-kind-registration/2', name: 'issue9.need16.root/2', version: '2.0.0', digest, contract: { name: 'bitspark.bundle-kind-contract', version: '1.0.0' }, capabilities: [] };
const contract = { form: 'bitspark.bundle-kind-contract/1', kind: registration.name, logical: { ports: {}, unknownPorts: 'allow' }, materialized: { ports: {}, unknownPorts: 'allow' } };
const codec = { createComposeContext: () => undefined, compose: (node) => ({ kind: node.kind, facts: node.facts, slots: node.slots }), createDecomposeContext: () => undefined, decompose: (node) => ({ kind: node.kind, facts: node.facts, slots: node.slots }) };

test('v2 archive explicitly accounts for metadata outside the manifest', async () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration, codec, contract);
  const directory = mkdtempSync(path.join(os.tmpdir(), 'issue9-need16-'));
  try {
    const result = await composeBundleV2Archive({ declaration: { form: bundleDeclarationV2Form, kind: registration.name, facts: [], slots: {} }, registry, outDirectory: directory, files: [{ path: 'output.txt', bytes: Buffer.from('ok'), producer: [], origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'def456' } }] });
    const entries = parseZip(readFileSync(result.archivePath));
    const archive = JSON.parse(entries.find((entry) => entry.name === 'bundle-archive.json').bytes.toString('utf8'));
    assert.deepEqual(archive.entryPolicy, { payloadPrefix: 'bundle/', outsideManifest: ['bundle-archive.json', 'bundle-declaration.json', 'bundle-manifest.json'] });
    assert.deepEqual(verifyBundleV2Archive({ archivePath: result.archivePath }).manifest.files.map((file) => file.path), ['output.txt']);
  } finally { rmSync(directory, { recursive: true, force: true }); registry.close(); }
});

test('v2 archive rejects an entry outside the declared accounting rule', async () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration, codec, contract);
  const directory = mkdtempSync(path.join(os.tmpdir(), 'issue9-need16-extra-'));
  try {
    const result = await composeBundleV2Archive({ declaration: { form: bundleDeclarationV2Form, kind: registration.name, facts: [], slots: {} }, registry, outDirectory: directory, files: [{ path: 'output.txt', bytes: Buffer.from('ok'), producer: [], origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'def456' } }] });
    const entries = parseZip(readFileSync(result.archivePath));
    writeFileSync(result.archivePath, writeZip([...entries, { name: 'unaccounted.txt', bytes: Buffer.from('unexpected') }]));
    assert.throws(() => verifyBundleV2Archive({ archivePath: result.archivePath }), /unaccounted entry/);
  } finally { rmSync(directory, { recursive: true, force: true }); registry.close(); }
});
