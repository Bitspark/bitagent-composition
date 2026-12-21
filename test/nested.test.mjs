import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { composeBundle, digestLock, verifyArchiveFile, verifyMaterializedBundle, writeZip } from '../src/index.mjs';
import { canonicalJson, createBundleRequest, createLock } from '../src/phase1.mjs';

const digestBytes = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const bytesOf = (value) => Buffer.from(canonicalJson(value), 'utf8');

function childArchive(directory, rootDirectory = 'child-composition') {
  const commit = 'a'.repeat(40);
  const lock = createLock({
    compositionId: 'child-composition',
    family: 'fixture',
    product: 'child',
    picks: [{ id: 'provider', role: 'provider', kind: 'runtime', exclusive: true, source: { type: 'git', repository: 'fixture/provider', url: 'https://example.invalid/provider.git', commit } }],
    policy: { network: 'off' },
  });
  const entryBytes = Buffer.from('export default async () => ({ open: async () => ({ ok: true }) });\n');
  const lockBytes = bytesOf(lock);
  const prefix = rootDirectory === '' ? '' : `${rootDirectory}/`;
  const files = [
    { path: `${prefix}lock.json`, bytes: lockBytes, kind: 'metadata' },
    { path: `${prefix}entry.mjs`, bytes: entryBytes, component: 'provider', kind: 'runtime' },
  ];
  const manifest = {
    form: 'bitagent.composition.bundle/1',
    bundleId: 'child-bundle',
    compositionId: 'child-composition',
    family: 'fixture',
    product: 'child',
    lockDigest: digestLock(lock),
    tool: { repository: 'fixture/composition', commit, version: '0.1.0' },
    mode: 'runtime',
    components: [{ pickId: 'provider', role: 'provider', kind: 'runtime', commit, outputRoots: [rootDirectory || 'bundle'] }],
    files: files.map((file) => ({ path: file.path, size: file.bytes.length, sha256: digestBytes(file.bytes), ...(file.component ? { component: file.component } : {}), kind: file.kind })),
    entrypoints: [{ name: 'provider', path: `${prefix}entry.mjs`, component: 'provider' }],
    reproducibility: { deterministicArchive: true, sourceDateEpoch: 0, environmentPinned: true, limitations: [] },
  };
  const manifestBytes = bytesOf(manifest);
  const archive = writeZip([
    ...files,
    { path: `${prefix}manifest.json`, bytes: manifestBytes, kind: 'manifest' },
  ].map((file) => ({ name: file.path, bytes: file.bytes, executable: false })));
  const archivePath = path.join(directory, 'child.zip');
  writeFileSync(archivePath, archive);
  return { archivePath, digest: digestBytes(archive), lock, manifest, manifestDigest: digestBytes(manifestBytes) };
}

function parentRequest(child, archivePath) {
  const lock = createLock({
    compositionId: 'parent-composition',
    family: 'fixture',
    product: 'parent',
    picks: [{
      id: 'child', role: 'child-composition', kind: 'composition', exclusive: true,
      source: { type: 'artifact', uri: `file://${archivePath}`, digest: child.digest, mediaType: 'application/zip' },
      child: { compositionId: child.manifest.compositionId, bundleId: child.manifest.bundleId, bundleDigest: child.digest, lockDigest: digestLock(child.lock), manifestDigest: child.manifestDigest, entrypoint: 'provider' },
    }],
    policy: { network: 'off' },
  });
  return createBundleRequest({ lock, expectedLockDigest: digestLock(lock), output: { archivePath: 'parent.zip', format: 'zip', mode: 'source', includeEvidence: false, includeTestReports: false, rootDirectory: 'parent-composition' }, build: { installDependencies: false, runTests: false, failOnTestFailure: true, cleanCheckout: true, cachePolicy: 'disabled', sourceDateEpoch: 0 }, verification: { verifyGitCommit: true, verifyTreeDigest: false, verifyInterfaceClaims: true, reopenArchive: true }, execution: { network: 'off' } });
}

test('nested composition artifacts retain child identity and wire child entrypoints', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-nested-'));
  try {
    const child = childArchive(directory);
    const request = parentRequest(child, child.archivePath);
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'child', root: child.archivePath }] };
    const composed = composeBundle({ request, sources, outDirectory: directory });
    assert.deepEqual(composed.manifest.children.map((entry) => entry.pickId), ['child']);
    assert.equal(composed.manifest.children[0].entrypoint, 'provider');
    assert.equal(composed.manifest.entrypoints[0].name, 'child/provider');
    const unpacked = path.join(directory, 'unpacked');
    const verified = verifyArchiveFile({ archivePath: composed.archivePath, into: unpacked, expectedBundleDigest: composed.result.archive.sha256, expectedLockDigest: digestLock(request.lock) });
    const childProof = verifyMaterializedBundle({ root: verified.into, bundleDigest: composed.result.archive.sha256, request: { child: 'child', entrypoint: 'provider' } });
    assert.equal(childProof.bundleId, 'child-bundle');
    assert.equal(childProof.bundleDigest, child.digest);
    assert.equal(childProof.entrypoints[0].path, 'parent-composition/components/child/bundle/child-composition/entry.mjs');
    assert.equal(readFileSync(path.join(unpacked, childProof.entrypoints[0].path), 'utf8').includes('export default'), true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('nested composition accepts a child archive whose manifest is at the archive root', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-nested-root-'));
  try {
    const child = childArchive(directory, '');
    const request = parentRequest(child, child.archivePath);
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'child', root: child.archivePath }] };
    const composed = composeBundle({ request, sources, outDirectory: directory });
    const unpacked = path.join(directory, 'unpacked');
    const verified = verifyArchiveFile({ archivePath: composed.archivePath, into: unpacked, expectedBundleDigest: composed.result.archive.sha256, expectedLockDigest: digestLock(request.lock) });
    const childProof = verifyMaterializedBundle({ root: verified.into, bundleDigest: composed.result.archive.sha256, request: { child: 'child', entrypoint: 'provider' } });
    assert.equal(childProof.bundleDigest, child.digest);
    assert.equal(childProof.entrypoints[0].path, 'parent-composition/components/child/bundle/entry.mjs');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

