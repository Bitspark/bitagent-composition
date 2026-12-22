import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { compareUtf16, digestBytes, safeArchivePath, writeZip, parseZip, extractEntries } from '../providers/zip-format.mjs';
import { canonicalJson } from '../data/json.mjs';
import { bundleDeclarationV2Form, bundleManifestV2Form } from './registry.mjs';
import { verifyBundleManifestV2 } from './verify.mjs';

export const bundleArchiveV2Form = 'bitspark.bundle-archive/2';

function archiveEntry(name, bytes, executable = false) {
  safeArchivePath(name);
  return { name, bytes: Buffer.from(bytes), executable: executable === true };
}

function canonical(value) { return Buffer.from(canonicalJson(value), 'utf8'); }

function producerPath(value, field = 'producer') {
  if (!Array.isArray(value) || value.some((segment) => (typeof segment !== 'string' && !Number.isInteger(segment)) || (typeof segment === 'string' && segment.length === 0) || (typeof segment === 'number' && segment < 0))) throw new TypeError(`${field} must be a non-negative slot path`);
  return Object.freeze([...value]);
}

function producerNode(root, pathValue) {
  let node = root;
  const producer = producerPath(pathValue);
  for (let index = 0; index < producer.length; index += 2) {
    const slot = producer[index];
    const childIndex = producer[index + 1];
    if (typeof slot !== 'string' || !Number.isInteger(childIndex) || childIndex < 0 || !node?.slots || !Array.isArray(node.slots[slot]) || node.slots[slot][childIndex] === undefined) throw new TypeError(`producer path does not identify a declaration node: ${JSON.stringify(producer)}`);
    node = node.slots[slot][childIndex];
  }
  if (producer.length % 2 !== 0) throw new TypeError(`producer path must alternate slot and index: ${JSON.stringify(producer)}`);
  return node;
}

/**
 * Publish an archive through a same-directory temporary file. The temporary
 * path is never exposed as a completed archive. A post-publish step may still
 * refuse the result, in which case the newly published file is removed so a
 * failed run cannot leave a finished-looking artifact behind.
 */
function publishArchive(archivePath, bytes) {
  mkdirSync(path.dirname(archivePath), { recursive: true });
  const temporaryPath = `${archivePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  let published = false;
  try {
    writeFileSync(temporaryPath, bytes, { flag: 'wx' });
    // Preserve the v2 create-only contract. A failed run must not replace an
    // archive another run already published at this destination.
    try { lstatSync(archivePath); } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      renameSync(temporaryPath, archivePath);
      published = true;
    }
    if (!published) {
      const error = new Error(`archive already exists: ${archivePath}`);
      error.code = 'EEXIST';
      throw error;
    }
  } catch (error) {
    try { rmSync(temporaryPath, { force: true }); } catch { /* preserve original failure */ }
    throw error;
  }
  return () => {
    if (!published) return;
    try { rmSync(archivePath, { force: true }); } catch { /* preserve the post-archive failure */ }
  };
}

/** Write a deterministic v2 archive from a registered declaration and caller-owned file entries. */
export async function composeBundleV2Archive({ declaration, registry, files = [], packages = [], steps = [], outDirectory = process.cwd(), archiveName = 'bundle.zip', sourceDateEpoch = 0, preArchive = undefined, postArchive = undefined } = {}) {
  if (!registry || typeof registry.compose !== 'function' || typeof registry.createLock !== 'function' || typeof registry.createManifest !== 'function') throw new TypeError('registry must be a RegisteredDataPackRegistry');
  const canonicalDeclaration = registry.canonicalize(declaration, 'logical');
  const lock = registry.createLock(canonicalDeclaration);
  const materialized = await registry.compose(canonicalDeclaration);
  const normalizedFiles = files.map((file, index) => {
    if (file === null || typeof file !== 'object' || typeof file.path !== 'string' || !(file.bytes instanceof Uint8Array) || !Array.isArray(file.producer)) throw new TypeError(`files[${index}] must contain path, Uint8Array bytes, and producer slot path`);
    if (Object.hasOwn(file, 'kind')) throw new TypeError(`files[${index}].kind is derived from producer and must not be supplied`);
    const producer = producerPath(file.producer, `files[${index}].producer`);
    const producerValue = producerNode(canonicalDeclaration, producer);
    if (file.origin === null || typeof file.origin !== 'object') throw new TypeError(`files[${index}] must contain an origin record`);
    return { path: file.path, bytes: Buffer.from(file.bytes), producer: { path: producer, kind: producerValue.kind }, origin: Object.freeze({ ...file.origin }), type: file.type ?? 'file', executable: file.executable === true, ...(file.target === undefined ? {} : { target: file.target }) };
  }).sort((left, right) => compareUtf16(left.path, right.path));
  const descriptors = normalizedFiles.map((file) => ({ path: file.path, size: file.bytes.length, sha256: digestBytes(file.bytes), kind: file.producer.kind, producer: file.producer, origin: file.origin, type: file.type, executable: file.executable, ...(file.target === undefined ? {} : { target: file.target }) }));
  const manifest = registry.createManifest({ lock, root: registry.hash(materialized, 'materialized'), files: descriptors, packages, steps });
  if (typeof preArchive === 'function') await preArchive(Object.freeze({ declaration: canonicalDeclaration, materialized, lock, manifest, files: Object.freeze(normalizedFiles.map((file) => Object.freeze({ ...file }))) }));
  const declarationEntry = archiveEntry('bundle-declaration.json', canonical(canonicalDeclaration));
  const manifestEntry = archiveEntry('bundle-manifest.json', canonical(manifest));
  const fileEntries = normalizedFiles.map((file) => archiveEntry(`bundle/${file.path}`, file.bytes, file.executable));
  const entryPolicy = { payloadPrefix: 'bundle/', outsideManifest: ['bundle-archive.json', 'bundle-declaration.json', 'bundle-manifest.json'] };
  const archive = [archiveEntry('bundle-archive.json', canonical({ form: bundleArchiveV2Form, format: 'zip', declaration: 'bundle-declaration.json', manifest: 'bundle-manifest.json', root: manifest.root, lockDigest: manifest.lockDigest, files: descriptors, ...(manifest.packages === undefined ? {} : { packages: manifest.packages }), ...(manifest.steps === undefined ? {} : { steps: manifest.steps }), entryPolicy, policy: { compression: 'store', deterministic: true, sourceDateEpoch } })), declarationEntry, manifestEntry, ...fileEntries];
  const bytes = writeZip(archive, sourceDateEpoch);
  const archivePath = path.resolve(outDirectory, archiveName);
  const removePublishedArchive = publishArchive(archivePath, bytes);
  const result = Object.freeze({ archivePath, bundleDigest: digestBytes(bytes), bytes: bytes.length, declaration: canonicalDeclaration, materialized, lock, manifest });
  try {
    if (typeof postArchive === 'function') await postArchive(result);
  } catch (error) {
    removePublishedArchive();
    throw error;
  }
  return result;
}

/** Verify and optionally extract a v2 archive without loading producer codecs. */
export function verifyBundleV2Archive({ archivePath, into = undefined, expectedBundleDigest = undefined } = {}) {
  const bytes = readFileSync(path.resolve(archivePath));
  const bundleDigest = digestBytes(bytes);
  if (expectedBundleDigest !== undefined && expectedBundleDigest !== bundleDigest) throw new Error('v2 archive digest differs from expected bundle digest');
  const entries = parseZip(bytes);
  const archiveEntryValue = entries.find((entry) => entry.name === 'bundle-archive.json');
  const declarationEntry = entries.find((entry) => entry.name === 'bundle-declaration.json');
  const manifestEntry = entries.find((entry) => entry.name === 'bundle-manifest.json');
  if (!archiveEntryValue || !declarationEntry || !manifestEntry) throw new Error('v2 archive is missing its metadata entries');
  const archive = JSON.parse(archiveEntryValue.bytes.toString('utf8'));
  if (archive.form !== bundleArchiveV2Form || archive.format !== 'zip') throw new Error('v2 archive metadata form is invalid');
  if (Buffer.compare(canonical(archive), archiveEntryValue.bytes) !== 0 || archive.declaration !== 'bundle-declaration.json' || archive.manifest !== 'bundle-manifest.json') throw new Error('v2 archive metadata is not canonical');
  const declaration = JSON.parse(declarationEntry.bytes.toString('utf8'));
  if (declaration.form !== bundleDeclarationV2Form || Buffer.compare(canonical(declaration), declarationEntry.bytes) !== 0) throw new Error('v2 declaration is not canonical');
  const manifest = JSON.parse(manifestEntry.bytes.toString('utf8'));
  if (manifest.form !== bundleManifestV2Form || Buffer.compare(canonical(manifest), manifestEntry.bytes) !== 0) throw new Error('v2 manifest is not canonical');
  const entryPolicy = archive.entryPolicy;
  if (entryPolicy === null || typeof entryPolicy !== 'object' || entryPolicy.payloadPrefix !== 'bundle/' || !Array.isArray(entryPolicy.outsideManifest) || canonicalJson(entryPolicy.outsideManifest) !== canonicalJson(['bundle-archive.json', 'bundle-declaration.json', 'bundle-manifest.json'])) throw new Error('v2 archive entry accounting policy is invalid');
  if (archive.root !== manifest.root || archive.lockDigest !== manifest.lockDigest || canonicalJson(archive.files) !== canonicalJson(manifest.files) || canonicalJson(archive.packages ?? []) !== canonicalJson(manifest.packages ?? []) || canonicalJson(archive.steps ?? []) !== canonicalJson(manifest.steps ?? [])) throw new Error('v2 archive metadata does not match its manifest');
  for (const descriptor of manifest.files) {
    const producer = descriptor.producer;
    if (producer === null || typeof producer !== 'object' || !Array.isArray(producer.path) || producer.kind !== descriptor.kind) throw new Error(`v2 archive file producer metadata is invalid: ${descriptor.path}`);
    const producerValue = producerNode(declaration, producer.path);
    if (producerValue.kind !== descriptor.kind) throw new Error(`v2 archive file producer kind differs: ${descriptor.path}`);
  }
  const outsideManifest = new Set(entryPolicy.outsideManifest);
  const names = new Set(entries.map((entry) => entry.name));
  for (const name of outsideManifest) if (!names.has(name)) throw new Error(`v2 archive is missing an outside-manifest entry: ${name}`);
  for (const entry of entries) if (!outsideManifest.has(entry.name) && !entry.name.startsWith(entryPolicy.payloadPrefix)) throw new Error(`v2 archive contains an unaccounted entry: ${entry.name}`);
  const fileEntries = entries.filter((entry) => entry.name.startsWith(entryPolicy.payloadPrefix)).map((entry) => ({ ...entry, path: entry.name.slice(entryPolicy.payloadPrefix.length) }));
  const actual = new Map(fileEntries.map((entry) => [entry.path, { bytes: entry.bytes, executable: entry.executable, type: entry.type, target: entry.linkTarget }]));
  verifyBundleManifestV2(manifest, actual);
  if (into !== undefined) extractEntries(fileEntries, path.resolve(into));
  return Object.freeze({ archivePath: path.resolve(archivePath), bundleDigest, bytes: bytes.length, declaration, manifest, files: fileEntries, ...(into === undefined ? {} : { into: path.resolve(into) }) });
}
