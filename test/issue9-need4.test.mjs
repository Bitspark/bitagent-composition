import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RegisteredDataPackRegistry, composeBundleV2Archive, verifyBundleV2Archive } from '../src/v2/index.mjs';

const digest = (letter) => `sha256:${letter.repeat(64)}`;
const kind = 'issue9.build/2';
const registration = { form: 'bitspark.bundle-kind-registration/2', name: kind, version: '2.0.0', digest: digest('a'), contract: { name: 'bitspark.bundle-kind-contract', version: '1.0.0' }, capabilities: [] };
const contract = { form: 'bitspark.bundle-kind-contract/1', kind, logical: { ports: {}, unknownPorts: 'allow' }, materialized: { ports: {}, unknownPorts: 'allow' } };
const declaration = { form: 'bitspark.bundle-declaration/2', kind, facts: [], slots: {} };
const origin = { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'def456' };
const codec = { createComposeContext: () => undefined, compose: (node) => node, createDecomposeContext: () => undefined, decompose: (node) => node };

function registry() {
  const value = new RegisteredDataPackRegistry();
  value.register(registration, codec, contract);
  return value;
}

test('v2 archive keeps handed build inputs separate from produced outputs', async () => {
  const value = registry();
  const directory = mkdtempSync(path.join(os.tmpdir(), 'issue9-need4-'));
  try {
    const result = await composeBundleV2Archive({
      declaration,
      registry: value,
      outDirectory: directory,
      inputs: [{ path: 'src/request.json', bytes: Buffer.from('{"source":true}\n'), producer: [], origin }],
      outputs: [{ path: 'dist/result.json', bytes: Buffer.from('{"built":true}\n'), producer: [], origin: { type: 'step', name: 'build', kind } }],
      steps: [{ name: 'build', kind }],
    });
    assert.deepEqual(result.manifest.inputs.map((file) => ({ path: file.path, role: file.role })), [{ path: 'src/request.json', role: 'input' }]);
    assert.deepEqual(result.manifest.files.map((file) => ({ path: file.path, role: file.role })), [{ path: 'dist/result.json', role: 'output' }]);
    const checked = verifyBundleV2Archive({ archivePath: result.archivePath, into: path.join(directory, 'unpacked') });
    assert.equal(checked.inputs[0].path, 'src/request.json');
    assert.equal(checked.inputs[0].role, 'input');
    assert.equal(checked.outputs[0].path, 'dist/result.json');
    assert.equal(checked.outputs[0].role, 'output');
    assert.equal(readFileSync(path.join(directory, 'unpacked', 'bundle-inputs', 'src', 'request.json'), 'utf8'), '{"source":true}\n');
    assert.equal(readFileSync(path.join(directory, 'unpacked', 'bundle', 'dist', 'result.json'), 'utf8'), '{"built":true}\n');
  } finally {
    value.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('v2 manifest rejects unsafe and duplicate role paths', () => {
  const value = registry();
  try {
    const lock = value.createLock(declaration);
    const descriptor = { path: 'same.txt', size: 1, sha256: digest('b'), producer: { kind, path: [] }, origin, type: 'file', executable: false };
    assert.throws(() => value.createManifest({ root: lock.root, lock, files: [descriptor, descriptor] }), /duplicate path/);
    assert.throws(() => value.createManifest({ root: lock.root, lock, files: [{ ...descriptor, path: '../escape' }] }), /relative archive path/);
  } finally {
    value.close();
  }
});

test('v2 manifests preserve safe parent-relative symlink targets', () => {
  const value = registry();
  try {
    const lock = value.createLock(declaration);
    const manifest = value.createManifest({ root: lock.root, lock, files: [{ path: 'bin/current', size: 4, sha256: digest('b'), producer: { kind, path: [] }, origin, role: 'output', type: 'symlink', target: '../release/run', executable: false }] });
    assert.equal(manifest.files[0].target, '../release/run');
  } finally {
    value.close();
  }
});

test('v2 archive refuses an input/output collision and a role mismatch', async () => {
  const value = registry();
  const directory = mkdtempSync(path.join(os.tmpdir(), 'issue9-need4-'));
  try {
    await assert.rejects(composeBundleV2Archive({ declaration, registry: value, outDirectory: directory, inputs: [{ path: 'same.txt', bytes: Buffer.from('in'), producer: [], origin }], outputs: [{ path: 'same.txt', bytes: Buffer.from('out'), producer: [], origin }] }), /input\/output path collision/);
    await assert.rejects(composeBundleV2Archive({ declaration, registry: value, outDirectory: directory, inputs: [{ path: 'input.txt', bytes: Buffer.from('in'), producer: [], origin, role: 'output' }] }), /role must be input/);
  } finally {
    value.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
