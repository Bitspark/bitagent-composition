import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseJson } from '../data/json.mjs';
import { digestBundleDeclaration, validateBundleDeclaration } from '../data/pack/model.mjs';
import { writeZip as archiveWriteZip, parseZip as archiveParseZip, extractEntries as archiveExtractEntries, archiveLimits, genericBundleArchiveForm, digestBytes, bytesOf, compareUtf16, safeArchivePath, safeSymlinkTarget } from './zip-format.mjs';

export { genericBundleArchiveForm };
const GENERIC_ARCHIVE_FORMAT = 'zip';
const GENERIC_ARCHIVE_COMPRESSION = 'store';
const SHA256 = /^sha256:[0-9a-f]{64}$/;
import { BundleOperationError, fail } from './archive-errors.mjs';
export { BundleOperationError, archiveLimits, digestBytes, bytesOf, compareUtf16, safeArchivePath, safeSymlinkTarget };
export function ensureUniqueArchiveEntries(entries, code = 'archive_invalid') {
  const seen = new Set();
  for (const entry of entries) {
    safeArchivePath(entry.name);
    if (seen.has(entry.name)) fail(code, `archive entry path is used more than once: ${entry.name}`, { path: entry.name });
    seen.add(entry.name);
  }
}

export function publishFile(temporary, destination) {
  try {
    renameSync(temporary, destination);
    return;
  } catch (renameError) {
    // Never fall back to a potentially partial copy over a published artifact.
    // A platform that cannot atomically replace an existing destination must
    // fail while leaving that destination untouched.
    throw renameError;
  }
}

export function writePublishedFile(destination, bytes) {
  mkdirSync(path.dirname(destination), { recursive: true });
  const temporary = `${destination}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  try {
    writeFileSync(temporary, bytes, { flag: 'wx' });
    publishFile(temporary, destination);
  } catch (error) {
    try { rmSync(temporary, { force: true }); } catch { /* preserve original failure */ }
    throw error;
  }
}

export function collectBundleArchiveEntries(root, prefix = 'bundle') {
  const entries = [];
  const walk = (directory, relative) => {
    const names = readdirSync(directory).sort(compareUtf16);
    for (const name of names) {
      const local = path.join(directory, name);
      const nested = relative === '' ? name : `${relative}/${name}`;
      const entry = lstatSync(local);
      if (entry.isSymbolicLink()) fail('materialization_invalid', `bundle output contains a symbolic link at ${nested}`);
      if (entry.isDirectory()) walk(local, nested);
      else if (entry.isFile()) entries.push({ name: `${prefix}/${nested}`, bytes: readFileSync(local), executable: (entry.mode & 0o111) !== 0 });
      else fail('materialization_invalid', `bundle output contains a non-file entry at ${nested}`);
    }
  };
  const rootEntry = lstatSync(root);
  if (rootEntry.isSymbolicLink() || !rootEntry.isDirectory()) fail('materialization_invalid', 'bundle path must be a regular directory');
  walk(root, '');
  return entries;
}

function archiveSourceDateEpoch(value) {
  return Number.isFinite(value) ? value : 0;
}

function genericArchiveEntryDescriptor(entry) {
  const type = entry.type ?? 'file';
  return {
    path: entry.name,
    size: entry.bytes.length,
    sha256: digestBytes(entry.bytes),
    type,
    executable: type === 'file' && entry.executable === true,
    ...(type === 'symlink' ? { target: entry.linkTarget } : {}),
  };
}

function genericArchiveManifest({ declarationEntry, bundleEntries, recipeHash, sourceDateEpoch }) {
  return {
    form: genericBundleArchiveForm,
    format: GENERIC_ARCHIVE_FORMAT,
    root: 'bundle/',
    declaration: genericArchiveEntryDescriptor(declarationEntry),
    recipeHash,
    files: bundleEntries.map(genericArchiveEntryDescriptor).sort((left, right) => compareUtf16(left.path, right.path)),
    policy: {
      compression: GENERIC_ARCHIVE_COMPRESSION,
      deterministic: true,
      sourceDateEpoch: archiveSourceDateEpoch(sourceDateEpoch),
    },
  };
}

function requireRegistrySurface(registry, methods, label) {
  if (registry === null || (typeof registry !== 'object' && typeof registry !== 'function')
    || methods.some((method) => typeof registry[method] !== 'function')) {
    fail('registry_invalid', `${label} must expose ${methods.join(', ')}`);
  }
  return registry;
}

function registrySurface(registry) {
  return registry !== null && (typeof registry === 'object' || typeof registry === 'function')
    && typeof registry.canonicalize === 'function'
    && typeof registry.compose === 'function'
    && (typeof registry.recipeHash === 'function' || typeof registry.hash === 'function');
}

/** Materializes a declaration and writes its directory as a deterministic generic ZIP. */
export async function composeBundleDeclaration({ declaration: declarationValue, registry, outDirectory, archiveName = 'bundle.zip', sourceDateEpoch = 0 } = {}) {
  requireRegistrySurface(registry, ['canonicalize', 'compose'], 'registry');
  if (typeof registry.recipeHash !== 'function' && typeof registry.hash !== 'function') fail('registry_invalid', 'registry must expose recipeHash or hash');
  const declaration = await registry.canonicalize(declarationValue);
  if (typeof archiveName !== 'string' || archiveName.length === 0 || archiveName.includes('\0') || archiveName.includes('/') || archiveName.includes('\\') || archiveName === '.' || archiveName === '..') fail('archive_path_invalid', 'archiveName must be a plain file name');
  const destinationDirectory = path.resolve(outDirectory ?? process.cwd());
  const archivePath = path.join(destinationDirectory, archiveName);
  const bundle = await registry.compose(declaration);
  const recipeHash = await (registry.recipeHash ?? registry.hash).call(registry, declaration);
  if (bundle === null || typeof bundle !== 'object' || typeof bundle.path !== 'string') fail('registry_invalid', 'registry compose must return a bundle with a path');
  if (!SHA256.test(recipeHash)) fail('registry_invalid', 'registry recipeHash must be a sha256 digest');
  const declarationEntry = { name: 'bundle-declaration.json', bytes: bytesOf(declaration), executable: false };
  const bundleEntries = collectBundleArchiveEntries(bundle.path);
  const archiveManifest = genericArchiveManifest({ declarationEntry, bundleEntries, recipeHash, sourceDateEpoch });
  const archiveManifestEntry = { name: 'bundle-archive.json', bytes: bytesOf(archiveManifest), executable: false };
  const zipEntries = [archiveManifestEntry, declarationEntry, ...bundleEntries];
  ensureUniqueArchiveEntries(zipEntries);
  const zipBytes = archiveWriteZip(zipEntries, sourceDateEpoch);
  writePublishedFile(archivePath, zipBytes);
  return { archivePath, bundle, recipeHash, bundleDigest: digestBytes(zipBytes), bytes: zipBytes.length };
}

export function readArchiveBytes(archivePath, maxArchiveBytes) {
  const archive = path.resolve(archivePath);
  const limits = archiveLimits(maxArchiveBytes === undefined ? {} : { maxArchiveBytes });
  let metadata;
  try { metadata = lstatSync(archive); }
  catch (error) { fail('archive_path_invalid', `archive cannot be read: ${error?.message ?? String(error)}`, { cause: error }); }
  if (metadata.isSymbolicLink() || !metadata.isFile()) fail('archive_path_invalid', 'archive path must be a regular file');
  if (metadata.size > limits.maxArchiveBytes) fail('archive_invalid', `archive exceeds ${limits.maxArchiveBytes} bytes`);
  const bytes = readFileSync(archive);
  if (bytes.length > limits.maxArchiveBytes) fail('archive_invalid', `archive exceeds ${limits.maxArchiveBytes} bytes`);
  return { archive, bytes, limits };
}

function readGenericBundleArchive({ archivePath, expectedBundleDigest, expectedRecipeHash, maxArchiveBytes } = {}) {
  const { archive, bytes, limits } = readArchiveBytes(archivePath, maxArchiveBytes);
  const bundleDigest = digestBytes(bytes);
  if (expectedBundleDigest !== undefined && bundleDigest !== expectedBundleDigest) fail('bundle_digest_mismatch', 'archive digest differs from expected bundle digest');
  const entries = archiveParseZip(bytes, limits);
  const archiveManifestEntry = entries.find((entry) => entry.name === 'bundle-archive.json');
  if (archiveManifestEntry === undefined) fail('archive_invalid', 'generic bundle archive has no bundle-archive.json');
  let archiveManifest;
  try { archiveManifest = parseJson(archiveManifestEntry.bytes.toString('utf8'), 'bundle-archive.json'); }
  catch (error) { fail('archive_invalid', `bundle-archive.json is invalid: ${error instanceof Error ? error.message : String(error)}`, { cause: error }); }
  if (archiveManifest === null || typeof archiveManifest !== 'object' || Array.isArray(archiveManifest)
    || archiveManifest.form !== genericBundleArchiveForm || archiveManifest.format !== GENERIC_ARCHIVE_FORMAT
    || archiveManifest.root !== 'bundle/' || !SHA256.test(archiveManifest.recipeHash)
    || !Array.isArray(archiveManifest.files)) fail('archive_invalid', 'bundle-archive.json has an invalid generic archive contract');
  const archiveManifestKeys = new Set(['form', 'format', 'declaration', 'root', 'recipeHash', 'files', 'policy']);
  if (Object.keys(archiveManifest).some((key) => !archiveManifestKeys.has(key))) fail('archive_invalid', 'bundle-archive.json has unknown fields');
  const policy = archiveManifest.policy;
  if (policy === null || typeof policy !== 'object' || Array.isArray(policy)
    || Object.keys(policy).some((key) => !new Set(['compression', 'deterministic', 'sourceDateEpoch']).has(key))
    || policy.compression !== GENERIC_ARCHIVE_COMPRESSION || policy.deterministic !== true
    || !Number.isFinite(policy.sourceDateEpoch)) fail('archive_invalid', 'bundle-archive.json has an invalid archive policy');
  if (!Buffer.from(bytesOf(archiveManifest)).equals(archiveManifestEntry.bytes)) fail('archive_invalid', 'bundle-archive.json is not canonical JSON');
  const declarationEntry = entries.find((entry) => entry.name === 'bundle-declaration.json');
  if (declarationEntry === undefined) fail('archive_invalid', 'generic bundle archive has no bundle-declaration.json');
  const bundleEntries = entries.filter((entry) => entry !== declarationEntry && entry !== archiveManifestEntry);
  for (const entry of bundleEntries) if (!entry.name.startsWith('bundle/') || entry.name.length === 'bundle/'.length) fail('archive_invalid', `generic bundle archive has an entry outside bundle/: ${entry.name}`);
  const descriptors = new Map();
  const descriptorKeys = new Set(['path', 'size', 'sha256', 'type', 'executable', 'target']);
  const validateDescriptor = (descriptor, label, { declaration = false } = {}) => {
    if (descriptor === null || typeof descriptor !== 'object' || Array.isArray(descriptor)) fail('archive_invalid', `${label} is not an object`);
    if (Object.keys(descriptor).some((key) => !descriptorKeys.has(key))) fail('archive_invalid', `${label} has unknown fields`);
    if (typeof descriptor.path !== 'string') fail('archive_invalid', `${label}.path is invalid`);
    safeArchivePath(descriptor.path);
    if (declaration ? descriptor.path !== 'bundle-declaration.json' : (!descriptor.path.startsWith('bundle/') || descriptor.path === 'bundle/')) fail('archive_invalid', `${label}.path is outside the bundle root`);
    if (!Number.isSafeInteger(descriptor.size) || descriptor.size < 0 || !SHA256.test(descriptor.sha256)) fail('archive_invalid', `${label} size or digest is invalid`);
    if (descriptor.type !== 'file' && descriptor.type !== 'symlink') fail('archive_invalid', `${label}.type is invalid`);
    if (typeof descriptor.executable !== 'boolean') fail('archive_invalid', `${label}.executable is invalid`);
    if (descriptor.type === 'symlink') {
      if (typeof descriptor.target !== 'string') fail('archive_invalid', `${label}.target is missing`);
      safeSymlinkTarget(descriptor.target, `${label}.target`);
    } else if (Object.hasOwn(descriptor, 'target')) fail('archive_invalid', `${label}.target is only valid for symlinks`);
    if (declaration && (descriptor.type !== 'file' || descriptor.executable !== false)) fail('archive_invalid', 'declaration descriptor must be a non-executable file');
    return descriptor;
  };
  const declarationDescriptor = validateDescriptor(archiveManifest.declaration, 'bundle-archive.json declaration', { declaration: true });
  for (const [index, descriptor] of archiveManifest.files.entries()) {
    const checked = validateDescriptor(descriptor, `bundle-archive.json files[${index}]`);
    if (descriptors.has(checked.path) || checked.path === declarationDescriptor.path || checked.path === archiveManifestEntry.name) fail('archive_invalid', `bundle-archive.json lists duplicate or reserved path ${checked.path}`);
    descriptors.set(checked.path, checked);
  }
  const descriptorPaths = [...descriptors.keys()];
  if (descriptorPaths.some((value, index) => index > 0 && compareUtf16(descriptorPaths[index - 1], value) >= 0)) fail('archive_invalid', 'bundle-archive.json files are not sorted or unique');
  const verifyEntry = (entry, descriptor, label) => {
    if (descriptor === undefined || entry.bytes.length !== descriptor.size || digestBytes(entry.bytes) !== descriptor.sha256 || entry.type !== descriptor.type || entry.executable !== descriptor.executable || (entry.type === 'symlink' && entry.linkTarget !== descriptor.target)) fail('archive_invalid', `${label} does not match bundle-archive.json`);
  };
  verifyEntry(declarationEntry, declarationDescriptor, 'bundle-declaration.json');
  if (bundleEntries.length !== descriptors.size) fail('archive_invalid', 'bundle archive file set differs from bundle-archive.json');
  for (const entry of bundleEntries) {
    const descriptor = descriptors.get(entry.name);
    verifyEntry(entry, descriptor, `archive entry ${entry.name}`);
  }
  for (const [name, descriptor] of descriptors) {
    const entry = bundleEntries.find((candidate) => candidate.name === name);
    verifyEntry(entry, descriptor, `archive entry ${name}`);
  }
  let declaration;
  try {
    declaration = validateBundleDeclaration(parseJson(declarationEntry.bytes.toString('utf8'), 'bundle-declaration.json'));
  } catch (error) {
    fail('archive_invalid', `bundle-declaration.json is invalid: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (!Buffer.from(bytesOf(declaration)).equals(declarationEntry.bytes)) fail('archive_invalid', 'bundle-declaration.json is not canonical JSON');
  const recipeHash = digestBundleDeclaration(declaration);
  if (archiveManifest.recipeHash !== recipeHash) fail('archive_invalid', 'bundle-archive.json recipeHash does not match bundle-declaration.json');
  if (expectedRecipeHash !== undefined && recipeHash !== expectedRecipeHash) fail('recipe_hash_mismatch', 'archive declaration recipe hash differs from expected recipe hash');
  const files = bundleEntries.map((entry) => ({ ...entry, name: entry.name.slice('bundle/'.length) }));
  return { archivePath: archive, declaration, recipeHash, bundleDigest, bytes: bytes.length, files };
}

/** Extracts a generic declaration archive without invoking a registry. */
export function extractBundleArchive({ archivePath, into, expectedBundleDigest, expectedRecipeHash, maxArchiveBytes } = {}) {
  const result = readGenericBundleArchive({ archivePath, expectedBundleDigest, expectedRecipeHash, maxArchiveBytes });
  if (typeof into !== 'string' || into.length === 0) fail('archive_path_invalid', 'into must be a non-empty extraction directory');
  const destination = path.resolve(into);
  archiveExtractEntries(result.files, destination);
  return { ...result, into: destination };
}

function sameBundleFiles(left, right) {
  if (left.length !== right.length) return false;
  const orderedLeft = [...left].sort((a, b) => compareUtf16(a.name, b.name));
  const orderedRight = [...right].sort((a, b) => compareUtf16(a.name, b.name));
  return orderedLeft.every((entry, index) => entry.name === orderedRight[index].name
    && entry.executable === orderedRight[index].executable
    && Buffer.from(entry.bytes).equals(Buffer.from(orderedRight[index].bytes)));
}

/**
 * Decomposes a generic declaration archive and optionally checks it against a
 * caller-owned registry materialization before extracting its files.
 */
export async function decomposeBundleArchive({ archivePath, into, registry, verifyAgainstRegistry = false, expectedBundleDigest, expectedRecipeHash, maxArchiveBytes } = {}) {
  const result = readGenericBundleArchive({ archivePath, expectedBundleDigest, expectedRecipeHash, maxArchiveBytes });
  let bundle;
  if (registry !== undefined && verifyAgainstRegistry !== true) fail('registry_verification_required', 'registry recomposition requires verifyAgainstRegistry: true');
  if (verifyAgainstRegistry === true) {
    if (!registrySurface(registry)) fail('registry_invalid', 'registry must implement canonicalize, compose, and recipeHash when verifyAgainstRegistry is true');
    const declaration = await registry.canonicalize(result.declaration);
    const registryRecipeHash = await (registry.recipeHash ?? registry.hash).call(registry, declaration);
    if (registryRecipeHash !== result.recipeHash) fail('recipe_hash_mismatch', 'registry canonical declaration differs from archive recipe hash');
    bundle = await registry.compose(declaration);
    if (bundle === null || typeof bundle !== 'object' || typeof bundle.path !== 'string') fail('registry_invalid', 'registry compose must return a bundle with a path');
    const materialized = collectBundleArchiveEntries(bundle.path).map((entry) => ({ ...entry, name: entry.name.slice('bundle/'.length) }));
    if (!sameBundleFiles(result.files, materialized)) fail('bundle_mismatch', 'archive files do not match the registry materialization');
  }
  if (typeof into !== 'string' || into.length === 0) fail('archive_path_invalid', 'into must be a non-empty extraction directory');
  const destination = path.resolve(into);
  archiveExtractEntries(result.files, destination);
  return { ...result, into: destination, bundle };
}
