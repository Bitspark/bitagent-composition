import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { compareUtf16, digestBytes, safeArchivePath, writeZip, parseZip, extractEntries } from '../providers/zip-format.mjs';
import { canonicalJson } from '../data/json.mjs';
import { bundleDeclarationV2Form, bundleManifestV2Form, bundleMaterializedV2Form } from './registry.mjs';
import { verifyBundleManifestV2 } from './verify.mjs';

export const bundleArchiveV2Form = 'bitspark.bundle-archive/2';
export const bundlePostArchiveResultV2Form = 'bitspark.bundle-post-archive-result/2';

function archiveEntry(name, bytes, executable = false, type = 'file', linkTarget = undefined) {
  safeArchivePath(name);
  if (type !== 'file' && type !== 'symlink') throw new TypeError(`archive entry ${name} has an invalid type`);
  return { name, bytes: Buffer.from(bytes), executable: executable === true, type, ...(type === 'symlink' ? { linkTarget: linkTarget ?? Buffer.from(bytes).toString('utf8') } : {}) };
}

function canonical(value) { return Buffer.from(canonicalJson(value), 'utf8'); }
function equalOptional(left, right) { return left === undefined && right === undefined || left !== undefined && right !== undefined && canonicalJson(left) === canonicalJson(right); }

const SHA256 = /^sha256:[0-9a-f]{64}$/;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
function validateMaterializedResult(value, label = 'postArchiveResult', active = new Set()) {
  if (!isRecord(value) || value.form !== bundleMaterializedV2Form || typeof value.kind !== 'string' || !Array.isArray(value.facts) || !isRecord(value.slots)) throw new TypeError(`${label} must be a bundle-materialized v2 pack`);
  if (active.has(value)) throw new TypeError(`${label} contains a cycle`);
  active.add(value);
  for (const [name, children] of Object.entries(value.slots)) {
    if (name.length === 0 || !Array.isArray(children)) throw new TypeError(`${label}.slots must map names to arrays`);
    children.forEach((child, index) => validateMaterializedResult(child, `${label}.slots.${name}[${index}]`, active));
  }
  active.delete(value);
  return value;
}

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

function normalizeArchiveFiles(files, role, declaration, field) {
  if (!Array.isArray(files)) throw new TypeError(`${field} must be an array`);
  return files.map((file, index) => {
    if (file === null || typeof file !== 'object' || typeof file.path !== 'string' || !(file.bytes instanceof Uint8Array) || !Array.isArray(file.producer)) throw new TypeError(`${field}[${index}] must contain path, Uint8Array bytes, and producer slot path`);
    if (Object.hasOwn(file, 'kind')) throw new TypeError(`${field}[${index}].kind is derived from producer and must not be supplied`);
    if (file.role !== undefined && file.role !== role) throw new TypeError(`${field}[${index}].role must be ${role}`);
    const producer = producerPath(file.producer, `${field}[${index}].producer`);
    const producerValue = producerNode(declaration, producer);
    if (file.origin === null || typeof file.origin !== 'object') throw new TypeError(`${field}[${index}] must contain an origin record`);
    const type = file.type ?? 'file';
    if (type !== 'file' && type !== 'symlink') throw new TypeError(`${field}[${index}].type must be file or symlink`);
    if (type === 'symlink' && typeof file.target !== 'string') throw new TypeError(`${field}[${index}].target is required for a symlink`);
    const bytes = type === 'symlink' ? Buffer.from(file.target, 'utf8') : Buffer.from(file.bytes);
    return { path: file.path, bytes, producer: { path: producer, kind: producerValue.kind }, origin: Object.freeze({ ...file.origin }), role, type, executable: file.executable === true, ...(type === 'symlink' ? { target: file.target } : {}) };
  }).sort((left, right) => compareUtf16(left.path, right.path));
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
export async function composeBundleV2Archive({ declaration, registry, files = [], outputs = undefined, inputs = [], packages = [], entrypoints = [], commands = [], steps = [], requirements = undefined, metadata = undefined, outDirectory = process.cwd(), archiveName = 'bundle.zip', sourceDateEpoch = 0, preArchive = undefined, postArchive = undefined, postArchiveResultPath = undefined } = {}) {
  if (!registry || typeof registry.compose !== 'function' || typeof registry.createLock !== 'function' || typeof registry.createManifest !== 'function') throw new TypeError('registry must be a RegisteredDataPackRegistry');
  const canonicalDeclaration = registry.canonicalize(declaration, 'logical');
  const lock = registry.createLock(canonicalDeclaration);
  const materialized = await registry.compose(canonicalDeclaration);
  if (outputs !== undefined && files.length > 0) throw new TypeError('provide outputs or files, not both');
  const normalizedFiles = normalizeArchiveFiles(outputs ?? files, 'output', canonicalDeclaration, outputs === undefined ? 'files' : 'outputs');
  const normalizedInputs = normalizeArchiveFiles(inputs, 'input', canonicalDeclaration, 'inputs');
  const outputPaths = new Set(normalizedFiles.map((file) => file.path));
  for (const file of normalizedInputs) if (outputPaths.has(file.path)) throw new TypeError(`input/output path collision: ${file.path}`);
  const descriptors = normalizedFiles.map((file) => ({ path: file.path, size: file.bytes.length, sha256: digestBytes(file.bytes), kind: file.producer.kind, producer: file.producer, origin: file.origin, type: file.type, executable: file.executable, ...(file.target === undefined ? {} : { target: file.target }) }));
  const inputDescriptors = normalizedInputs.map((file) => ({ path: file.path, size: file.bytes.length, sha256: digestBytes(file.bytes), kind: file.producer.kind, producer: file.producer, origin: file.origin, type: file.type, executable: file.executable, ...(file.target === undefined ? {} : { target: file.target }) }));
  const manifest = registry.createManifest({ lock, root: registry.hash(materialized, 'materialized'), files: descriptors, inputs: inputDescriptors, packages, entrypoints, commands, steps, requirements, metadata });
  if (typeof preArchive === 'function') await preArchive(Object.freeze({ declaration: canonicalDeclaration, materialized, lock, manifest, files: Object.freeze(normalizedFiles.map((file) => Object.freeze({ ...file }))), outputs: Object.freeze(normalizedFiles.map((file) => Object.freeze({ ...file }))), inputs: Object.freeze(normalizedInputs.map((file) => Object.freeze({ ...file }))) }));
  const declarationEntry = archiveEntry('bundle-declaration.json', canonical(canonicalDeclaration));
  const manifestEntry = archiveEntry('bundle-manifest.json', canonical(manifest));
  const fileEntries = normalizedFiles.map((file) => archiveEntry(`bundle/${file.path}`, file.bytes, file.executable, file.type, file.target));
  const inputEntries = normalizedInputs.map((file) => archiveEntry(`bundle-inputs/${file.path}`, file.bytes, file.executable, file.type, file.target));
  const entryPolicy = { payloadPrefix: 'bundle/', ...(inputDescriptors.length ? { inputPrefix: 'bundle-inputs/' } : {}), outsideManifest: ['bundle-archive.json', 'bundle-declaration.json', 'bundle-manifest.json'] };
  const archive = [archiveEntry('bundle-archive.json', canonical({ form: bundleArchiveV2Form, format: 'zip', declaration: 'bundle-declaration.json', manifest: 'bundle-manifest.json', root: manifest.root, lockDigest: manifest.lockDigest, files: manifest.files, ...(manifest.inputs === undefined ? {} : { inputs: manifest.inputs }), ...(manifest.packages === undefined ? {} : { packages: manifest.packages }), ...(manifest.entrypoints === undefined ? {} : { entrypoints: manifest.entrypoints }), ...(manifest.commands === undefined ? {} : { commands: manifest.commands }), ...(manifest.steps === undefined ? {} : { steps: manifest.steps }), ...(manifest.requirements === undefined ? {} : { requirements: manifest.requirements }), ...(manifest.metadata === undefined ? {} : { metadata: manifest.metadata }), entryPolicy, policy: { compression: 'deflate', deterministic: true, sourceDateEpoch } })), declarationEntry, manifestEntry, ...fileEntries, ...inputEntries];
  const bytes = writeZip(archive, sourceDateEpoch);
  const archivePath = path.resolve(outDirectory, archiveName);
  const removePublishedArchive = publishArchive(archivePath, bytes);
  const bundleDigest = digestBytes(bytes);
  const baseResult = Object.freeze({ archivePath, bundleDigest, bytes: bytes.length, declaration: canonicalDeclaration, materialized, lock, manifest, outputs: Object.freeze(normalizedFiles.map((file) => Object.freeze({ ...file }))), inputs: Object.freeze(normalizedInputs.map((file) => Object.freeze({ ...file }))) });
  let resultPath;
  try {
    const postResult = typeof postArchive === 'function' ? await postArchive(baseResult) : undefined;
    if (postResult !== undefined && isRecord(postResult) && postResult.form === bundleMaterializedV2Form) {
      validateMaterializedResult(postResult);
      const canonicalResult = registry.canonicalize(postResult, 'materialized');
      const resultDigest = registry.hash(canonicalResult, 'materialized');
      const envelope = { form: bundlePostArchiveResultV2Form, archiveDigest: bundleDigest, resultDigest, result: canonicalResult };
      resultPath = path.resolve(postArchiveResultPath ?? `${archivePath}.result.json`);
      mkdirSync(path.dirname(resultPath), { recursive: true });
      writeFileSync(resultPath, Buffer.concat([canonical(envelope), Buffer.from('\n')]), { flag: 'wx' });
      return Object.freeze({ ...baseResult, postArchiveResultPath: resultPath, postArchiveResult: Object.freeze(envelope) });
    }
  } catch (error) {
    removePublishedArchive();
    if (resultPath !== undefined) { try { rmSync(resultPath, { force: true }); } catch { /* preserve original failure */ } }
    throw error;
  }
  return baseResult;
}

export function verifyBundleV2PostArchiveResult({ resultPath, expectedArchiveDigest = undefined, registry = undefined } = {}) {
  if (typeof resultPath !== 'string' || resultPath.length === 0) throw new TypeError('resultPath must be a non-empty string');
  const resolvedPath = path.resolve(resultPath);
  const bytes = readFileSync(resolvedPath);
  let envelope;
  try { envelope = JSON.parse(bytes.toString('utf8')); } catch (error) { throw new Error(`v2 post-archive result is invalid JSON: ${error.message}`); }
  if (!isRecord(envelope) || envelope.form !== bundlePostArchiveResultV2Form || !SHA256.test(envelope.archiveDigest) || !SHA256.test(envelope.resultDigest)) throw new Error('v2 post-archive result has an invalid envelope');
  const canonicalBytes = bytes[bytes.length - 1] === 0x0a ? bytes.subarray(0, bytes.length - 1) : bytes;
  if (Buffer.compare(canonical(envelope), canonicalBytes) !== 0) throw new Error('v2 post-archive result is not canonical JSON');
  if (expectedArchiveDigest !== undefined && expectedArchiveDigest !== envelope.archiveDigest) throw new Error('v2 post-archive result archive digest differs from expected archive digest');
  validateMaterializedResult(envelope.result, 'postArchiveResult.result');
  if (registry !== undefined) {
    const canonicalResult = registry.canonicalize(envelope.result, 'materialized');
    if (canonicalJson(canonicalResult) !== canonicalJson(envelope.result)) throw new Error('v2 post-archive result is not canonically normalized');
    if (registry.hash(canonicalResult, 'materialized') !== envelope.resultDigest) throw new Error('v2 post-archive result digest differs from its materialized pack');
  }
  return Object.freeze({ resultPath: resolvedPath, archiveDigest: envelope.archiveDigest, resultDigest: envelope.resultDigest, result: envelope.result });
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
  if (entryPolicy === null || typeof entryPolicy !== 'object' || entryPolicy.payloadPrefix !== 'bundle/' || (entryPolicy.inputPrefix !== undefined && entryPolicy.inputPrefix !== 'bundle-inputs/') || !Array.isArray(entryPolicy.outsideManifest) || canonicalJson(entryPolicy.outsideManifest) !== canonicalJson(['bundle-archive.json', 'bundle-declaration.json', 'bundle-manifest.json'])) throw new Error('v2 archive entry accounting policy is invalid');
  if (archive.root !== manifest.root || archive.lockDigest !== manifest.lockDigest || canonicalJson(archive.files) !== canonicalJson(manifest.files) || canonicalJson(archive.inputs ?? []) !== canonicalJson(manifest.inputs ?? []) || canonicalJson(archive.packages ?? []) !== canonicalJson(manifest.packages ?? []) || canonicalJson(archive.entrypoints ?? []) !== canonicalJson(manifest.entrypoints ?? []) || canonicalJson(archive.commands ?? []) !== canonicalJson(manifest.commands ?? []) || canonicalJson(archive.steps ?? []) !== canonicalJson(manifest.steps ?? []) || !equalOptional(archive.requirements, manifest.requirements) || !equalOptional(archive.metadata, manifest.metadata)) throw new Error('v2 archive metadata does not match its manifest');
  for (const descriptor of [...manifest.files, ...(manifest.inputs ?? [])]) {
    const producer = descriptor.producer;
    if (producer === null || typeof producer !== 'object' || !Array.isArray(producer.path) || producer.kind !== descriptor.kind) throw new Error(`v2 archive file producer metadata is invalid: ${descriptor.path}`);
    const producerValue = producerNode(declaration, producer.path);
    if (producerValue.kind !== descriptor.kind) throw new Error(`v2 archive file producer kind differs: ${descriptor.path}`);
  }
  const outsideManifest = new Set(entryPolicy.outsideManifest);
  const names = new Set(entries.map((entry) => entry.name));
  for (const name of outsideManifest) if (!names.has(name)) throw new Error(`v2 archive is missing an outside-manifest entry: ${name}`);
  for (const entry of entries) if (!outsideManifest.has(entry.name) && !entry.name.startsWith(entryPolicy.payloadPrefix) && (entryPolicy.inputPrefix === undefined || !entry.name.startsWith(entryPolicy.inputPrefix))) throw new Error(`v2 archive contains an unaccounted entry: ${entry.name}`);
  const fileEntries = entries.filter((entry) => entry.name.startsWith(entryPolicy.payloadPrefix)).map((entry) => ({ ...entry, path: entry.name.slice(entryPolicy.payloadPrefix.length), role: 'output' }));
  const inputEntries = entryPolicy.inputPrefix === undefined ? [] : entries.filter((entry) => entry.name.startsWith(entryPolicy.inputPrefix)).map((entry) => ({ ...entry, path: entry.name.slice(entryPolicy.inputPrefix.length), role: 'input' }));
  const outputs = new Map(fileEntries.map((entry) => [entry.path, { bytes: entry.bytes, executable: entry.executable, type: entry.type, target: entry.linkTarget }]));
  const inputs = new Map(inputEntries.map((entry) => [entry.path, { bytes: entry.bytes, executable: entry.executable, type: entry.type, target: entry.linkTarget }]));
  verifyBundleManifestV2(manifest, { outputs, inputs });
  if (into !== undefined) extractEntries([archiveEntryValue, declarationEntry, manifestEntry, ...fileEntries, ...inputEntries], path.resolve(into));
  return Object.freeze({ archivePath: path.resolve(archivePath), bundleDigest, bytes: bytes.length, declaration, manifest, files: fileEntries, outputs: fileEntries, inputs: inputEntries, ...(into === undefined ? {} : { into: path.resolve(into) }) });
}
