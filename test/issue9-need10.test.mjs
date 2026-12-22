import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';
import { verifyBundleManifestV2 } from '../src/v2/verify.mjs';
import { composeBundleV2Archive, verifyBundleV2Archive, bundleArchiveV2Form } from '../src/v2/archive.mjs';
import { parseZip } from '../src/providers/zip-format.mjs';
import { RegisteredDataPackRegistry } from '../src/v2/registry.mjs';

const digest = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const zeroDigest = `sha256:${'0'.repeat(64)}`;

test('v2 verification names every file difference and retains structured details', () => {
  const expectedA = Buffer.from('ok');
  const expectedB = Buffer.from('target');
  const expectedC = Buffer.from('run');
  const manifest = {
    form: 'bitspark.bundle-manifest/2',
    root: zeroDigest,
    lockDigest: zeroDigest,
    kinds: [
      { name: 'fixture.file/1', version: '1.0.0', digest: zeroDigest },
      { name: 'fixture.link/1', version: '1.0.0', digest: zeroDigest },
      { name: 'fixture.script/1', version: '1.0.0', digest: zeroDigest },
    ],
    files: [
      { path: 'a.txt', size: expectedA.length, sha256: digest(expectedA), kind: 'fixture.file/1', producer: { kind: 'fixture.file/1', path: [] }, origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'def456' }, role: 'output', type: 'file', executable: false },
      { path: 'b.link', size: expectedB.length, sha256: digest(expectedB), kind: 'fixture.link/1', producer: { kind: 'fixture.link/1', path: [] }, origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'ghi789' }, role: 'output', type: 'symlink', target: 'bin/tool', executable: false },
      { path: 'c.sh', size: expectedC.length, sha256: digest(expectedC), kind: 'fixture.script/1', producer: { kind: 'fixture.script/1', path: [] }, origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'jkl012' }, role: 'output', type: 'file', executable: true },
    ],
  };
  const actual = new Map([
    ['a.txt', { bytes: Buffer.from('bad'), type: 'file', executable: false }],
    ['b.link', { bytes: expectedB, type: 'file', target: 'other/tool', executable: false }],
    ['c.sh', { bytes: expectedC, type: 'file', executable: false }],
  ]);

  assert.throws(() => verifyBundleManifestV2(manifest, actual), (error) => {
    assert.equal(error.code, 'manifest_invalid');
    assert.match(error.message, /a\.txt: size differs/);
    assert.match(error.message, /a\.txt: digest differs/);
    assert.match(error.message, /b\.link: type differs/);
    assert.match(error.message, /b\.link: target differs/);
    assert.match(error.message, /c\.sh: executable mark differs/);
    assert.deepEqual(error.details.differences.map((difference) => difference.kind), ['size', 'digest', 'type', 'target', 'executable']);
    return true;
  });
});

test('v2 tree and archive verification are available through the command line', async () => {
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const directory = mkdtempSync(path.join(root, 'test', '.issue9-need10-'));
  try {
    const kind = 'fixture.need10/1';
    const contract = { form: 'bitspark.bundle-kind-contract/1', kind, logical: { ports: {}, unknownPorts: 'reject' }, materialized: { ports: {}, unknownPorts: 'reject' } };
    const codec = { createComposeContext: () => undefined, compose: (node) => ({ kind: node.kind, facts: node.facts, slots: {} }), createDecomposeContext: () => undefined, decompose: (node) => ({ kind: node.kind, facts: node.facts, slots: {} }) };
    const registry = new RegisteredDataPackRegistry();
    registry.register({ form: 'bitspark.bundle-kind-registration/2', name: kind, version: '1.0.0', digest: zeroDigest, contract: { name: 'bitspark.bundle-kind-contract', version: '1.0.0' }, capabilities: [] }, codec, contract);
    const declaration = { form: 'bitspark.bundle-declaration/2', kind, facts: [], slots: {} };
    const archivePath = path.join(directory, 'bundle.zip');
    const content = Buffer.from('#!/bin/sh\necho ok\n');
    await composeBundleV2Archive({ declaration, registry, outDirectory: path.dirname(archivePath), archiveName: path.basename(archivePath), files: [{ path: 'run.sh', bytes: content, producer: [], origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'def456' }, executable: false }] });
    const extracted = path.join(directory, 'tree');
    const verified = verifyBundleV2Archive({ archivePath });
    assert.equal(verified.manifest.form, 'bitspark.bundle-manifest/2');
    mkdirSync(extracted, { recursive: true });
    for (const entry of parseZip(readFileSync(archivePath))) {
      const destination = path.join(extracted, ...entry.name.split('/'));
      mkdirSync(path.dirname(destination), { recursive: true });
      writeFileSync(destination, entry.bytes);
      if (entry.executable) chmodSync(destination, 0o755);
    }
    const tree = spawnSync(process.execPath, [path.join(root, 'bin', 'bitagent-bundle.mjs'), 'verify', '--tree', extracted], { cwd: root, encoding: 'utf8' });
    assert.equal(tree.status, 0, tree.stderr);
    assert.equal(JSON.parse(tree.stdout).form, 'bitspark.bundle-manifest/2');
    const archive = spawnSync(process.execPath, [path.join(root, 'bin', 'bitagent-bundle.mjs'), 'verify', '--archive', archivePath, '--into', path.join(directory, 'archive-tree')], { cwd: root, encoding: 'utf8' });
    assert.equal(archive.status, 0, archive.stderr);
    assert.equal(JSON.parse(archive.stdout).form, bundleArchiveV2Form);
    assert.equal(readFileSync(path.join(directory, 'archive-tree', 'bundle-archive.json'), 'utf8').length > 0, true);
    assert.equal(readFileSync(path.join(directory, 'archive-tree', 'bundle-declaration.json'), 'utf8').length > 0, true);
    assert.equal(readFileSync(path.join(directory, 'archive-tree', 'bundle-manifest.json'), 'utf8').length > 0, true);
    const unpackedCheck = spawnSync(process.execPath, [path.join(root, 'bin', 'bitagent-bundle.mjs'), 'verify', '--tree', path.join(directory, 'archive-tree')], { cwd: root, encoding: 'utf8' });
    assert.equal(unpackedCheck.status, 0, unpackedCheck.stderr);
    writeFileSync(path.join(extracted, 'bundle', 'run.sh'), Buffer.from('tampered\n'));
    const mismatch = spawnSync(process.execPath, [path.join(root, 'bin', 'bitagent-bundle.mjs'), 'verify', '--tree', extracted], { cwd: root, encoding: 'utf8' });
    assert.notEqual(mismatch.status, 0);
    assert.equal(JSON.parse(mismatch.stdout).code, 'tree');
    assert.match(mismatch.stdout, /size differs/);
    registry.close();
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

