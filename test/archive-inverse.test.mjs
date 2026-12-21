import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  BundleRegistry,
  FILE_BUNDLE_KIND,
  canonicalJson,
  digestBundleDeclaration,
  canonicalizeBundleDeclaration,
  composeBundleDeclaration,
  decomposeBundleArchive,
  extractBundleArchive,
  parseZip,
  registerBasicComposers,
  writeZip,
} from '../src/index.mjs';

const declaration = (kind, facts = [], slots = {}) => ({ kind, facts, slots });
const digest = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const archiveDescriptor = (pathValue, bytes, executable = false) => ({ path: pathValue, size: bytes.length, sha256: digest(bytes), type: 'file', executable });
const archivePolicy = { compression: 'store', deterministic: true, sourceDateEpoch: 0 };

function makeRegistry() {
  return registerBasicComposers(new BundleRegistry());
}

function fileDeclaration(content = 'round trip\n') {
  return declaration(FILE_BUNDLE_KIND, [['path', 'payload.txt'], ['content', content], ['executable', true]]);
}

test('generic archive extraction preserves declaration, recipe identity, bytes, and executable metadata', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-archive-inverse-'));
  const registry = makeRegistry();
  try {
    const declarationValue = fileDeclaration();
    const composed = await composeBundleDeclaration({ declaration: declarationValue, registry, outDirectory: directory });
    const extracted = extractBundleArchive({
      archivePath: composed.archivePath,
      into: path.join(directory, 'extracted'),
      expectedBundleDigest: composed.bundleDigest,
      expectedRecipeHash: composed.recipeHash,
    });
    assert.deepEqual(extracted.declaration, canonicalizeBundleDeclaration(declarationValue));
    assert.equal(extracted.recipeHash, composed.recipeHash);
    assert.equal(extracted.bundleDigest, composed.bundleDigest);
    assert.equal(readFileSync(path.join(extracted.into, 'payload.txt'), 'utf8'), 'round trip\n');
    assert.deepEqual(extracted.files.map((entry) => entry.name), ['payload.txt']);
    if (process.platform !== 'win32') assert.notEqual(extracted.files[0].executable, false);
  } finally {
    registry.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('decompose optionally rematerializes and proves the archive tree before extraction', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-archive-decompose-'));
  const registry = makeRegistry();
  try {
    const composed = await composeBundleDeclaration({ declaration: fileDeclaration(), registry, outDirectory: directory });
    const decomposed = await decomposeBundleArchive({
      archivePath: composed.archivePath,
      into: path.join(directory, 'decomposed'),
      registry,
      verifyAgainstRegistry: true,
      expectedBundleDigest: composed.bundleDigest,
      expectedRecipeHash: composed.recipeHash,
    });
    assert.equal(decomposed.bundle, composed.bundle);
    assert.equal(readFileSync(path.join(decomposed.into, 'payload.txt'), 'utf8'), 'round trip\n');
  } finally {
    registry.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('archive decompose bridge verifies by compose, while registry decompose invokes the codec inverse', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-archive-symmetry-'));
  const registry = new BundleRegistry();
  let decomposeCalls = 0;
  try {
    registry.register('fixture.archive-symmetry/1', {
      async compose({ kind, facts, slots }, context) {
        await context.context().writeFile('value.txt', Buffer.from('symmetric\n'));
        return { kind, facts, slots };
      },
      decompose({ kind, facts }) {
        decomposeCalls += 1;
        return { kind, facts, slots: {} };
      },
    });
    const declarationValue = declaration('fixture.archive-symmetry/1', [['value', 'symmetric']]);
    const composed = await composeBundleDeclaration({ declaration: declarationValue, registry, outDirectory: directory });
    await decomposeBundleArchive({
      archivePath: composed.archivePath,
      into: path.join(directory, 'extracted'),
      registry,
      verifyAgainstRegistry: true,
      expectedBundleDigest: composed.bundleDigest,
      expectedRecipeHash: composed.recipeHash,
    });
    assert.equal(decomposeCalls, 0, 'archive verification should not invoke a codec decompose method');
    const logical = await registry.decompose(composed.bundle);
    assert.deepEqual(logical, { kind: declarationValue.kind, facts: declarationValue.facts, slots: {} });
    assert.equal(decomposeCalls, 1);
  } finally {
    registry.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('decompose rejects a tampered file when a registry is supplied', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-archive-tamper-'));
  const registry = makeRegistry();
  try {
    const composed = await composeBundleDeclaration({ declaration: fileDeclaration(), registry, outDirectory: directory });
    const tampered = path.join(directory, 'tampered.zip');
    const entries = parseZip(readFileSync(composed.archivePath)).map((entry) => entry.name === 'bundle/payload.txt'
      ? { ...entry, bytes: Buffer.from('tampered\n') }
      : entry);
    writeFileSync(tampered, writeZip(entries));
    await assert.rejects(
      () => decomposeBundleArchive({ archivePath: tampered, into: path.join(directory, 'out'), registry, verifyAgainstRegistry: true }),
      (error) => error?.code === 'archive_invalid',
    );
  } finally {
    registry.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('generic extraction verifies the canonical file manifest before writing files', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-archive-manifest-integrity-'));
  const registry = makeRegistry();
  try {
    const composed = await composeBundleDeclaration({ declaration: fileDeclaration(), registry, outDirectory: directory });
    const entries = parseZip(readFileSync(composed.archivePath));
    const tamperedManifest = entries.map((entry) => {
      if (entry.name !== 'bundle-archive.json') return entry;
      const manifest = JSON.parse(entry.bytes.toString('utf8'));
      manifest.files[0].size += 1;
      return { ...entry, bytes: Buffer.from(canonicalJson(manifest), 'utf8') };
    });
    const tampered = path.join(directory, 'manifest-tampered.zip');
    writeFileSync(tampered, writeZip(tamperedManifest));
    assert.throws(() => extractBundleArchive({ archivePath: tampered, into: path.join(directory, 'out') }), (error) => error?.code === 'archive_invalid' && /does not match/i.test(error.message));
  } finally {
    registry.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('generic extraction rejects entries outside the bundle root and missing destinations', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-archive-invalid-'));
  try {
    const declarationBytes = Buffer.from(canonicalJson(canonicalizeBundleDeclaration(fileDeclaration())), 'utf8');
    const archive = path.join(directory, 'invalid.zip');
    const archiveManifest = Buffer.from(canonicalJson({
      form: 'bitspark.bundle-archive/1',
      format: 'zip',
      declaration: archiveDescriptor('bundle-declaration.json', declarationBytes),
      root: 'bundle/',
      recipeHash: `sha256:${'0'.repeat(64)}`,
      files: [],
      policy: archivePolicy,
    }));
    writeFileSync(archive, writeZip([
      { name: 'bundle-archive.json', bytes: archiveManifest },
      { name: 'bundle-declaration.json', bytes: declarationBytes },
      { name: 'extra.txt', bytes: Buffer.from('bad') },
    ]));
    assert.throws(() => extractBundleArchive({ archivePath: archive, into: path.join(directory, 'out') }), /generic archive contract|outside bundle/);
    const validArchive = path.join(directory, 'valid.zip');
    const validRecipeHash = digestBundleDeclaration(canonicalizeBundleDeclaration(fileDeclaration()));
    const payload = Buffer.from('round trip\n');
    const validArchiveManifest = Buffer.from(canonicalJson({
      form: 'bitspark.bundle-archive/1',
      format: 'zip',
      declaration: archiveDescriptor('bundle-declaration.json', declarationBytes),
      root: 'bundle/',
      recipeHash: validRecipeHash,
      files: [archiveDescriptor('bundle/payload.txt', payload)],
      policy: archivePolicy,
    }));
    writeFileSync(validArchive, writeZip([
      { name: 'bundle-archive.json', bytes: validArchiveManifest },
      { name: 'bundle-declaration.json', bytes: declarationBytes },
      { name: 'bundle/payload.txt', bytes: payload },
    ]));
    assert.throws(() => extractBundleArchive({ archivePath: validArchive }), /into must be/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('archive operation errors preserve low-level causes', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-archive-cause-'));
  try {
    assert.throws(
      () => extractBundleArchive({ archivePath: path.join(directory, 'missing.zip'), into: path.join(directory, 'out') }),
      (error) => error?.code === 'archive_path_invalid' && error.cause instanceof Error && error.details?.cause === error.cause,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
