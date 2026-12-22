import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { canonicalJson } from '../src/data/json.mjs';
import { verifyMaterializedTree } from '../src/providers/repository/tree-verification.mjs';

const digest = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const root = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(root, '..', 'bin', 'bitagent-bundle.mjs');
const standalone = path.join(root, '..', 'src', 'providers', 'repository', 'verify-tree-standalone.mjs');

function makeTree(parent, rootDirectory = 'fixture-bundle') {
  const tree = path.join(parent, 'unpacked');
  const bundle = path.join(tree, ...rootDirectory.split('/'));
  mkdirSync(bundle, { recursive: true });
  const data = Buffer.from('hello\n');
  writeFileSync(path.join(bundle, 'data.txt'), data);
  const checker = readFileSync(standalone);
  writeFileSync(path.join(bundle, 'verify-tree.mjs'), checker);
  const manifest = {
    form: 'bitagent.composition.bundle/1',
    bundleId: 'fixture-bundle', compositionId: 'fixture-composition', family: 'fixture', product: 'fixture',
    lockDigest: `sha256:${'0'.repeat(64)}`,
    tool: { repository: 'fixture/tool', commit: 'a'.repeat(40), version: '0.1.0' },
    mode: 'source',
    components: [{ pickId: 'fixture', role: 'fixture', kind: 'interface', outputRoots: [rootDirectory] }],
    files: [
      { path: `${rootDirectory}/data.txt`, size: data.length, sha256: digest(data), executable: false, kind: 'source', type: 'file' },
      { path: `${rootDirectory}/verify-tree.mjs`, size: checker.length, sha256: digest(checker), executable: false, kind: 'metadata', type: 'file' },
    ],
    entrypoints: [],
    reproducibility: { mode: 'portable-source', deterministicArchive: true, sourceDateEpoch: 0, environmentPinned: false, limitations: [] },
  };
  writeFileSync(path.join(bundle, 'manifest.json'), `${canonicalJson(manifest)}\n`);
  return { tree, bundle, manifest };
}

test('verifyMaterializedTree compares declared files and executable metadata', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-tree-verify-'));
  try {
    const fixture = makeTree(directory);
    const checked = verifyMaterializedTree({ treePath: fixture.tree });
    assert.equal(checked.ok, true);
    assert.equal(checked.files, 2);
    writeFileSync(path.join(fixture.bundle, 'data.txt'), 'changed\n');
    assert.throws(() => verifyMaterializedTree({ treePath: fixture.tree }), (error) => error?.code === 'tree_mismatch' && /digest differs/.test(error.message) && error.details.differences.some((difference) => difference.kind === 'size' || difference.kind === 'digest'));
    writeFileSync(path.join(fixture.bundle, 'data.txt'), 'hello\n');
    writeFileSync(path.join(fixture.bundle, 'extra.txt'), 'extra');
    assert.throws(() => verifyMaterializedTree({ treePath: fixture.tree }), (error) => error?.code === 'tree_mismatch' && error.details.differences.some((difference) => difference.kind === 'additional' && difference.path.endsWith('/extra.txt')));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('verify CLI and standalone checker report unpacked tree differences', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-tree-cli-'));
  try {
    const fixture = makeTree(directory);
    const verified = spawnSync(process.execPath, [cli, 'verify', '--tree', fixture.tree], { encoding: 'utf8' });
    assert.equal(verified.status, 0, verified.stderr);
    assert.equal(JSON.parse(verified.stdout).ok, true);
    const standalone = spawnSync(process.execPath, [path.join(fixture.bundle, 'verify-tree.mjs')], { encoding: 'utf8' });
    assert.equal(standalone.status, 0, standalone.stderr);
    writeFileSync(path.join(fixture.bundle, 'data.txt'), 'changed\n');
    const rejected = spawnSync(process.execPath, [cli, 'verify', '--tree', fixture.tree], { encoding: 'utf8' });
    assert.equal(rejected.status, 8);
    assert.equal(JSON.parse(rejected.stdout).code, 'tree');
    const standaloneRejected = spawnSync(process.execPath, [path.join(fixture.bundle, 'verify-tree.mjs')], { encoding: 'utf8' });
    assert.equal(standaloneRejected.status, 1);
    const standaloneResult = JSON.parse(standaloneRejected.stdout);
    assert.equal(standaloneResult.ok, false);
    assert.match(standaloneResult.message, /digest differs/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('verify tree discovery supports arbitrarily nested archive roots', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-tree-nested-'));
  try {
    const fixture = makeTree(directory, 'reader/bundles/fixture-bundle');
    assert.equal(verifyMaterializedTree({ treePath: fixture.tree }).ok, true);
    const checked = spawnSync(process.execPath, [path.join(fixture.bundle, 'verify-tree.mjs')], { encoding: 'utf8' });
    assert.equal(checked.status, 0, checked.stderr);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
