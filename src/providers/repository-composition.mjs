import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  canonicalJson,
  bundleManifestForm,
  CompositionValidationError,
  digestBundleRequest,
  digestBundleDeclaration,
  digestLock,
  lockForm,
  machineFactValuesForm,
  parseJson,
  planComposition,
  validateBundleManifest,
  validateBundleDeclaration,
  validateBundleRequest,
  validateBundleResult,
  validateCompositionSources,
  validateLock,
  validateRepositoryRole,
  validateRepositoryTargets,
  validateVerifiedBundle,
  targetRequirementsSatisfied,
  verifiedBundleForm,
} from '../data/model.mjs';
import { runCommand } from './command-runner.mjs';
import { writeZip as archiveWriteZip, parseZip as archiveParseZip, verifyArchiveEntries as archiveVerifyArchiveEntries, extractEntries as archiveExtractEntries } from './repository/archive-format.mjs';

const ZIP_LOCAL = 0x04034b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_END = 0x06054b50;
export const genericBundleArchiveForm = 'bitspark.bundle-archive/1';
const GENERIC_ARCHIVE_FORMAT = 'zip';
const GENERIC_ARCHIVE_COMPRESSION = 'store';
const ZIP32_MAX = 0xFFFFFFFF;
const ZIP32_ENTRY_MAX = 0xFFFF;
const SHA1 = /^[0-9a-f]{40}$/;
const SHA256 = /^sha256:[0-9a-f]{64}$/;
const GIT_MAX_BUFFER = 256 * 1024 * 1024;
// A committed blob is already bounded by the repository and must be copied into
// the archive. Do not impose a second fixed child-process ceiling here. The
// regular Git metadata commands retain a bounded buffer below.
// A single committed blob is bounded to the same size class as a ZIP entry.
const GIT_BLOB_MAX_BUFFER = 256 * 1024 * 1024;
const MAX_SOURCE_FILES = ZIP32_ENTRY_MAX;
const MAX_SOURCE_BYTES = 512 * 1024 * 1024;
const DEFAULT_ARCHIVE_LIMITS = Object.freeze({
  maxArchiveBytes: 512 * 1024 * 1024,
  maxEntries: ZIP32_ENTRY_MAX,
  maxEntryBytes: 256 * 1024 * 1024,
  maxTotalBytes: 512 * 1024 * 1024,
  maxPathBytes: 4096,
});

function archiveLimits(options = {}) {
  if (options === null || typeof options !== 'object') fail('archive_invalid', 'archive limits must be an object');
  const limits = { ...DEFAULT_ARCHIVE_LIMITS };
  for (const name of Object.keys(DEFAULT_ARCHIVE_LIMITS)) {
    if (options[name] === undefined) continue;
    const value = options[name];
    if (!Number.isSafeInteger(value) || value <= 0) fail('archive_invalid', `${name} must be a positive integer`);
    limits[name] = value;
  }
  if (limits.maxEntries > ZIP32_ENTRY_MAX) fail('archive_invalid', 'maxEntries exceeds ZIP32 limits');
  if (limits.maxArchiveBytes > ZIP32_MAX) fail('archive_invalid', 'maxArchiveBytes exceeds ZIP32 limits');
  if (limits.maxEntryBytes > ZIP32_MAX || limits.maxTotalBytes > ZIP32_MAX) fail('archive_invalid', 'archive entry limits exceed ZIP32 limits');
  return limits;
}

function publishFile(temporary, destination) {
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

function writePublishedFile(destination, bytes) {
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

function collectBundleArchiveEntries(root, prefix = 'bundle') {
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

function readArchiveBytes(archivePath, maxArchiveBytes) {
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

export class BundleOperationError extends Error {
  constructor(code, message, details = undefined, options = undefined) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'BundleOperationError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const fail = (code, message, details = undefined) => {
  const cause = details !== null && typeof details === 'object' ? details.cause : undefined;
  throw new BundleOperationError(code, message, details, cause === undefined ? undefined : { cause });
};
const digestBytes = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const bytesOf = (value) => Buffer.from(canonicalJson(value), 'utf8');
const slash = (value) => value.split(path.sep).join('/').replaceAll('\\', '/');
const asArchivePath = (value) => slash(value).replace(/^\.\//, '');

function safeArchivePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0') || value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) fail('archive_path_invalid', `unsafe archive path ${value}`);
  const parts = value.split('/');
  if (parts.some((part) => part.length === 0 || part === '.' || part === '..')) fail('archive_path_invalid', `unsafe archive path ${value}`);
  return value;
}

function ensureUniqueArchiveEntries(entries, code = 'archive_invalid') {
  const seen = new Set();
  for (const entry of entries) {
    safeArchivePath(entry.name);
    if (seen.has(entry.name)) fail(code, `archive entry path is used more than once: ${entry.name}`, { path: entry.name });
    seen.add(entry.name);
  }
  return entries;
}

function git(root, args, encoding = 'utf8') {
  try {
    return execFileSync('git', ['-C', root, ...args], { encoding, maxBuffer: GIT_MAX_BUFFER, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    const message = error?.stderr?.toString?.().trim() || error?.message || String(error);
    fail('source_invalid', message, { cause: error });
  }
}

function canonicalFolder(root) {
  try { return realpathSync.native(path.resolve(root)); }
  catch { return path.resolve(root); }
}

function gitWorktreeRoot(root) {
  const supplied = canonicalFolder(root);
  const top = canonicalFolder(git(root, ['rev-parse', '--show-toplevel']).trim());
  if (top !== supplied) fail('source_invalid', `source root is not its own Git worktree root: ${root}`);
  return top;
}

function gitHead(root) {
  gitWorktreeRoot(root);
  const head = git(root, ['rev-parse', 'HEAD']).trim();
  if (!SHA1.test(head)) fail('source_invalid', `source at ${root} has no full commit`);
  return head;
}

function gitBlob(root, relative) {
  try {
    const result = spawnSync('git', ['-C', root, 'cat-file', 'blob', `HEAD:${relative}`], {
      encoding: 'buffer',
      maxBuffer: GIT_BLOB_MAX_BUFFER,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (result.error || result.status !== 0) throw result.error ?? new Error(result.stderr?.toString?.().trim() || `git exited with status ${result.status}`);
    return result.stdout;
  } catch (error) {
    const message = error?.stderr?.toString?.().trim() || error?.message || String(error);
    fail('source_invalid', `cannot read tracked file ${relative}: ${message}`, { cause: error });
  }
}

function readJsonFile(file) {
  try { return parseJson(readFileSync(file, 'utf8'), file); }
  catch (error) { if (error instanceof BundleOperationError) throw error; fail('schema_invalid', error instanceof Error ? error.message : String(error), { cause: error }); }
}

function validateSourceRoots(request, sources) {
  const lockDigest = digestLock(request.lock);
  if (sources.lockDigest !== lockDigest) fail('identity_mismatch', 'sources lockDigest does not match the request lock');
  const byId = new Map(request.lock.picks.map((pick) => [pick.id, pick]));
  const roots = new Map();
  const canonicalRoots = new Map();
  for (const source of sources.sources) {
    if (!byId.has(source.pickId)) fail('source_selection_invalid', `sources names unknown pick ${source.pickId}`);
    if (roots.has(source.pickId)) fail('source_selection_invalid', `sources names pick ${source.pickId} twice`);
    if (!existsSync(source.root) || !statSync(source.root).isDirectory()) fail('source_invalid', `source root is not a directory: ${source.root}`);
    let canonicalRoot;
    try { canonicalRoot = realpathSync(source.root); }
    catch (error) { fail('source_invalid', `cannot resolve source root ${source.root}: ${error?.message ?? String(error)}`, { cause: error }); }
    const previous = [...canonicalRoots.entries()].find(([, root]) => root === canonicalRoot);
    if (previous !== undefined) fail('source_selection_invalid', `source picks ${previous[0]} and ${source.pickId} resolve to the same canonical directory: ${canonicalRoot}`);
    canonicalRoots.set(source.pickId, canonicalRoot);
    roots.set(source.pickId, source.root);
  }
  for (const pick of request.lock.picks) if (!roots.has(pick.id)) fail('source_selection_invalid', `sources omit pick ${pick.id}`);
  return { byId, roots };
}

function validateDeclarations(root, pick) {
  const roleFile = path.join(root, 'repository-role.json');
  const targetsFile = path.join(root, '.bitagent', 'targets.json');
  if (!existsSync(roleFile)) fail('declaration_invalid', `pick ${pick.id} has no repository-role.json`, { pickId: pick.id });
  if (!existsSync(targetsFile)) fail('declaration_invalid', `pick ${pick.id} has no .bitagent/targets.json`, { pickId: pick.id });
  const validate = (label, file, reader) => {
    try {
      return reader(readJsonFile(file));
    } catch (error) {
      const code = error?.code ?? (error instanceof CompositionValidationError ? error.code : 'declaration_invalid');
      const pathDetail = error?.path ? ` at ${error.path}` : '';
      fail(code, `pick ${pick.id} ${label} is invalid${pathDetail}: ${error?.message ?? String(error)}`, { pickId: pick.id, path: error?.path, cause: error });
    }
  };
  const role = validate('repository-role.json', roleFile, validateRepositoryRole);
  const targets = validate('.bitagent/targets.json', targetsFile, validateRepositoryTargets);
  // The repository declaration owns a domain role. The lock role is the composition's slot identity, so equal text is
  // neither required nor meaningful for compatibility.
  return { role, targets };
}

function trackedFiles(root, pickId) {
  const staged = git(root, ['ls-files', '--stage', '-z'], 'buffer').toString('utf8');
  const files = [];
  let totalBytes = 0;
  for (const record of staged.split('\0')) {
    if (!record) continue;
    if (files.length >= MAX_SOURCE_FILES) fail('source_resource_limit', `pick ${pickId} has more than ${MAX_SOURCE_FILES} tracked files`, { pickId, limit: MAX_SOURCE_FILES });
    const separator = record.indexOf('\t');
    if (separator < 0) fail('source_invalid', `git listed an invalid path for ${pickId}`);
    const header = record.slice(0, separator).split(' ');
    const mode = header[0];
    const relative = record.slice(separator + 1).replaceAll('\\', '/');
    safeArchivePath(relative);
    if (mode === '160000') fail('source_symlink', `pick ${pickId} contains a submodule ${relative}`);
    const local = path.join(root, ...relative.split('/'));
    let stat;
    try { stat = lstatSync(local); } catch { fail('source_invalid', `tracked file is missing: ${relative}`); }
    if (stat.isSymbolicLink() || !stat.isFile()) fail('source_symlink', `pick ${pickId} contains a non-regular file ${relative}`);
    // Read the committed blob instead of the checkout bytes. This keeps source archives identical when Git presents
    // LF blobs as CRLF working-tree files on Windows.
    const bytes = gitBlob(root, relative);
    totalBytes += bytes.length;
    if (totalBytes > MAX_SOURCE_BYTES) fail('source_resource_limit', `pick ${pickId} exceeds the ${MAX_SOURCE_BYTES}-byte source limit`, { pickId, limit: MAX_SOURCE_BYTES });
    files.push({ relative, bytes, executable: mode === '100755' });
  }
  return files;
}

function hasDirtyWorktree(root) {
  // Runtime fixtures and source checkouts may carry an executable bit in the
  // index while the checkout has a different local mode. Git's content diff
  // can ignore that mode-only difference when core.fileMode is disabled. A
  // content change still returns status 1, while command failures are handled
  // as invalid source input.
  const diff = spawnSync('git', ['-c', 'core.fileMode=false', '-C', root, 'diff', '--quiet', '--no-ext-diff', 'HEAD', '--'], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  if (diff.error || (diff.status !== 0 && diff.status !== 1)) {
    const message = diff.stderr?.toString?.().trim() || diff.error?.message || `git exited with status ${diff.status}`;
    fail('source_invalid', message);
  }
  if (diff.status === 1) return true;
  return git(root, ['ls-files', '--others', '--exclude-standard']).trim() !== '';
}

function collectTrackedFiles(root, pickId, rootDirectory, componentRoot = undefined) {
  const prefix = componentRoot ?? `${asArchivePath(rootDirectory)}/components/${pickId}`;
  const files = trackedFiles(root, pickId).map((file) => ({
    ...file,
    name: `${prefix}/${file.relative}`,
    kind: 'source',
    component: pickId,
  }));
  files.sort((left, right) => compareUtf16(left.name, right.name));
  return files;
}

function copyTrackedFiles(root, workspace, pickId) {
  for (const file of trackedFiles(root, pickId)) {
    const destination = path.join(workspace, ...file.relative.split('/'));
    mkdirSync(path.dirname(destination), { recursive: true });
    writeFileSync(destination, file.bytes, { flag: 'wx' });
    if (file.executable) chmodSync(destination, 0o755);
  }
}

function compareUtf16(left, right) {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = left.charCodeAt(index) - right.charCodeAt(index);
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
}

function treeDigest(files) {
  const value = files.map((item) => `${item.relative}\0${digestBytes(item.bytes)}\0${item.executable ? '755' : '644'}\n`).join('');
  return digestBytes(Buffer.from(value, 'utf8'));
}

function toolInfo() {
  const packageFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
  let version = '0.1.0';
  try { version = JSON.parse(readFileSync(packageFile, 'utf8')).version || version; } catch { /* package metadata is optional when installed */ }
  let commit = process.env.BITAGENT_TOOL_COMMIT;
  if (!commit) {
    try { commit = git(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), ['rev-parse', 'HEAD']).trim(); } catch { commit = '0000000000000000000000000000000000000000'; }
  }
  if (!SHA1.test(commit)) commit = '0000000000000000000000000000000000000000';
  return { repository: 'Bitspark/bitagent-composition', commit, version };
}

function machineFacts() {
  const facts = { os: process.platform, architecture: process.arch, node: process.versions.node, executor: process.env.BITAGENT_EXECUTOR ?? 'local' };
  try { facts.git = git(process.cwd(), ['--version']).trim().replace(/^git version\s+/i, ''); } catch { /* git is required for compose sources, but the fact is optional */ }
  try { const npm = commandExecutable(['npm', '--version']); facts.npm = execFileSync(npm.file, npm.args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch { /* npm is not required for source-only materialization */ }
  return { form: machineFactValuesForm, facts };
}

const EXECUTABLE_PICK_KINDS = new Set(['implementation', 'harness', 'runner', 'runtime', 'tool']);

function safeWorkspacePath(workspace, relative, field = 'path') {
  const normalized = relative.replaceAll('\\', '/');
  const candidate = path.resolve(workspace, ...normalized.split('/'));
  const lexical = path.relative(workspace, candidate);
  if (lexical !== '' && (lexical.startsWith(`..${path.sep}`) || path.isAbsolute(lexical))) fail('runtime_output_invalid', `${field} escapes the build workspace`);
  return candidate;
}

function safeSymlinkTarget(value, field = 'runtime symlink target') {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0') || value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) {
    fail('runtime_symlink', `${field} must be a non-empty relative POSIX path`);
  }
  return value;
}

function commandForTarget(target, targetName) {
  if (!target.commands) return undefined;
  const candidates = [process.platform, process.platform === 'win32' ? 'windows' : undefined, process.platform === 'darwin' ? 'macos' : undefined, process.platform === 'linux' ? 'linux' : undefined, process.platform === 'win32' ? undefined : 'posix', 'any'].filter(Boolean);
  for (const candidate of candidates) if (target.commands[candidate] !== undefined) return target.commands[candidate];
  fail('build_target_unavailable', `target ${targetName} has no command for ${process.platform}`);
}

function lifecycleEnvironment(request) {
  const environment = { ...process.env, ...(request.execution?.environment ?? {}) };
  if (request.execution?.network === 'off') {
    // npm honours this switch before it resolves a package. This is an
    // advisory tool setting, not a kernel-enforced network sandbox.
    environment.npm_config_offline = 'true';
    environment.npm_config_audit = 'false';
    environment.npm_config_fund = 'false';
  }
  return environment;
}

function quoteWindowsArgument(value) {
  const text = String(value);
  if (text !== '' && !/[\s"]/u.test(text)) return text;
  return `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1')}"`;
}

function windowsCommandLine(argv) {
  return argv.map((value) => quoteWindowsArgument(value)).join(' ');
}

function commandExecutable(argv) {
  if (process.platform !== 'win32') return { file: argv[0], args: argv.slice(1) };
  const command = String(argv[0]);
  const extensions = path.extname(command) ? [''] : ['.com', '.exe', '.bat', '.cmd', ''];
  const candidates = [];
  if (path.isAbsolute(command) || command.includes('\\') || command.includes('/')) {
    for (const extension of extensions) candidates.push(`${command}${extension}`);
  } else {
    const pathValue = process.env.Path ?? process.env.PATH ?? '';
    for (const directory of pathValue.split(path.delimiter).filter(Boolean)) for (const extension of extensions) candidates.push(path.join(directory, `${command}${extension}`));
  }
  const executable = candidates.find((candidate) => existsSync(candidate));
  if (!executable) fail('build_command_unavailable', `command ${command} was not found on PATH`);
  const extension = path.extname(executable).toLowerCase();
  if (extension === '.cmd' || extension === '.bat') return { file: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', windowsCommandLine([executable, ...argv.slice(1)])] };
  return { file: executable, args: argv.slice(1) };
}

function abortError(signal) {
  if (!signal?.aborted) return undefined;
  return new BundleOperationError('execution_cancelled', 'composition was cancelled by the caller');
}

function throwIfAborted(signal) {
  const error = abortError(signal);
  if (error) throw error;
}

async function runTargetCommand({ pickId, targetName, target, command, workspace, request, facts, signal }) {
  if (!targetRequirementsSatisfied(target, facts)) fail('build_requirements_unsatisfied', `target ${targetName} requirements are not satisfied on this machine`, { pickId, target: targetName });
  if (target.argsRequired === true) fail('build_target_args_required', `target ${targetName} requires caller arguments that the bundle request does not declare`, { pickId, target: targetName });
  const executable = commandExecutable(command);
  const started = Date.now();
  const result = await runCommand([executable.file, ...executable.args], {
    cwd: workspace,
    env: lifecycleEnvironment(request),
    timeoutMs: request.execution?.timeoutMs,
    maxStdoutBytes: 32 * 1024 * 1024,
    maxStderrBytes: 32 * 1024 * 1024,
    signal,
    windowsHide: true,
  });
  const stdout = Buffer.from(result.stdout ?? Buffer.alloc(0));
  const stderr = Buffer.from(result.stderr ?? Buffer.alloc(0));
  const durationMs = Date.now() - started;
  if (result.status === 'cancelled') fail('execution_cancelled', `command ${targetName} was cancelled`, { pickId, target: targetName, commandStatus: result.status, stdoutBytes: stdout.length, stderrBytes: stderr.length });
  if (result.status === 'timed_out') fail('execution_timeout', `command ${targetName} timed out`, { pickId, target: targetName, commandStatus: result.status, stdoutBytes: stdout.length, stderrBytes: stderr.length });
  if (result.status === 'output_limit') fail('execution_output_limit', `command ${targetName} exceeded its output limit`, { pickId, target: targetName, commandStatus: result.status, stdoutBytes: stdout.length, stderrBytes: stderr.length });
  if (result.status === 'spawn_failed') fail('execution_spawn_failed', `command ${targetName} could not start`, { pickId, target: targetName, commandStatus: result.status, cause: result.errorMessage });
  const status = result.status === 'passed' ? 'passed' : 'failed';
  const exitCode = result.exitCode === null || result.exitCode === undefined ? 1 : result.exitCode;
  const error = result.status === 'passed' ? undefined : Object.assign(new Error(result.errorMessage ?? `command ${result.status}`), { code: result.errorCode ?? result.status });
  return {
    status,
    operation: `${targetName}: ${command.join(' ')}`,
    exitCode,
    stdout,
    stderr,
    durationMs,
    ...(error ? { error } : {}),
    commandStatus: result.status,
    targetPurpose: target.purpose,
    pickId,
  };
}

function lifecycleStep(steps, operation) {
  if (steps.length === 0) return undefined;
  const failed = steps.find((step) => step.status === 'failed');
  return {
    status: failed ? 'failed' : 'passed',
    operation,
    ...(failed ? { exitCode: failed.exitCode } : {}),
    stdoutDigest: digestBytes(Buffer.concat(steps.map((step) => step.stdout))),
    stderrDigest: digestBytes(Buffer.concat(steps.map((step) => step.stderr))),
    durationMs: steps.reduce((total, step) => total + step.durationMs, 0),
  };
}

async function runTarget({ pickId, targets, targetName, workspace, request, facts, state, allowTestFailure, signal }) {
  throwIfAborted(signal);
  const target = targets.targets[targetName];
  if (target === undefined) fail('build_target_missing', `pick ${pickId} declares no target ${targetName}`, { pickId, target: targetName });
  if (state.stack.has(targetName)) fail('build_target_cycle', `target ${targetName} has a child cycle`, { pickId, target: targetName });
  if (state.executed.has(targetName)) return [];
  state.stack.add(targetName);
  const steps = [];
  for (const child of target.children ?? []) {
    const childTarget = targets.targets[child];
    if (childTarget === undefined) fail('build_target_missing', `target ${targetName} names unknown child ${child}`, { pickId, target: targetName });
    if (child === 'install' && request.build?.installDependencies !== true) {
      state.executed.add(child);
      continue;
    }
    const childSteps = await runTarget({ pickId, targets, targetName: child, workspace, request, facts, state, allowTestFailure, signal });
    steps.push(...childSteps);
    if (childSteps.some((step) => step.status === 'failed')) {
      state.stack.delete(targetName);
      state.executed.add(targetName);
      return steps;
    }
  }
  if (target.commands) {
    const command = commandForTarget(target, targetName);
    const step = await runTargetCommand({ pickId, targetName, target, command, workspace, request, facts, signal });
    steps.push(step);
    if (step.status === 'failed' && (target.purpose !== 'test' || !allowTestFailure)) {
      const detail = step.error?.message ?? `exit code ${step.exitCode}`;
      const code = step.commandStatus === 'cancelled'
        ? 'execution_cancelled'
        : (step.commandStatus === 'timed_out'
          ? 'execution_timeout'
          : (target.purpose === 'test' ? 'build_test_failed' : 'build_command_failed'));
      fail(code, `target ${targetName} for pick ${pickId} failed: ${detail}`, { pickId, target: targetName, exitCode: step.exitCode, commandStatus: step.commandStatus });
    }
  }
  state.stack.delete(targetName);
  state.executed.add(targetName);
  return steps;
}

async function lifecycleForPick({ pick, targets, workspace, request, facts, signal }) {
  const state = { executed: new Set(), stack: new Set() };
  const buildSteps = [];
  const testSteps = [];
  if (request.build?.installDependencies === true) {
    if (targets.targets.install === undefined) fail('build_target_missing', `pick ${pick.id} has no install target`, { pickId: pick.id, target: 'install' });
    buildSteps.push(...await runTarget({ pickId: pick.id, targets, targetName: 'install', workspace, request, facts, state, allowTestFailure: false, signal }));
  }
  const profileName = pick.buildProfile;
  const profile = profileName === undefined ? undefined : targets.targets[profileName];
  if (profileName !== undefined && profile === undefined) fail('build_target_missing', `pick ${pick.id} declares unknown buildProfile ${profileName}`, { pickId: pick.id, target: profileName });
  if (profileName !== undefined && profile?.purpose !== 'test' && request.output.mode !== 'source') {
    buildSteps.push(...await runTarget({ pickId: pick.id, targets, targetName: profileName, workspace, request, facts, state, allowTestFailure: false, signal }));
  }
  if (request.build?.runTests === true) {
    const testName = profile?.purpose === 'test' ? profileName : (targets.targets.test === undefined ? undefined : 'test');
    if (testName === undefined) fail('build_target_missing', `pick ${pick.id} has no test target`, { pickId: pick.id, target: 'test' });
    testSteps.push(...await runTarget({ pickId: pick.id, targets, targetName: testName, workspace, request, facts, state, allowTestFailure: request.build?.failOnTestFailure !== true, signal }));
  }
  return { build: lifecycleStep(buildSteps, 'build'), tests: lifecycleStep(testSteps, 'test') };
}

function collectOutputFiles(workspace, selectedPath, output, archiveRoot, pickId, executablePaths = new Set()) {
  const root = safeWorkspacePath(workspace, selectedPath, `pick ${pickId} output ${output.name}`);
  if (!existsSync(root)) {
    if (output.required === false) return { files: [], evidence: [], entrypoints: [] };
    fail('runtime_output_missing', `required output ${output.name} is missing for pick ${pickId}`, { pickId, output: output.name, path: selectedPath });
  }
  const files = [];
  const evidence = [];
  const entrypoints = [];
  const selectionRoot = canonicalFolder(root);
  const visit = (candidate, relativeToWorkspace, relativeToSelection) => {
    let stat;
    try { stat = lstatSync(candidate); } catch { fail('runtime_output_invalid', `output ${output.name} disappeared while composing`, { pickId, output: output.name }); }
    if (stat.isSymbolicLink()) {
      const rawTarget = readlinkSync(candidate, 'utf8');
      let resolved;
      try { resolved = canonicalFolder(realpathSync(candidate)); } catch {
        fail('runtime_symlink', `runtime output ${output.name} contains an unresolved symbolic link`, { pickId, output: output.name, path: relativeToWorkspace });
      }
      const target = path.isAbsolute(rawTarget) || /^[A-Za-z]:[\\/]/.test(rawTarget)
        ? slash(path.relative(path.dirname(candidate), resolved))
        : rawTarget.replaceAll('\\', '/');
      safeSymlinkTarget(target, `runtime output ${output.name} symlink target at ${relativeToWorkspace}`);
      const resolvedRelative = path.relative(selectionRoot, resolved);
      if (resolvedRelative === '' || resolvedRelative === '..' || resolvedRelative.startsWith(`..${path.sep}`) || path.isAbsolute(resolvedRelative)) {
        fail('runtime_symlink', `runtime output ${output.name} links outside its selected output`, { pickId, output: output.name, path: relativeToWorkspace });
      }
      const targetStat = lstatSync(resolved);
      if (!targetStat.isFile() && !targetStat.isDirectory()) fail('runtime_symlink', `runtime output ${output.name} links to a non-regular entry`, { pickId, output: output.name, path: relativeToWorkspace });
      const name = `${archiveRoot}/${relativeToWorkspace}`;
      if (files.some((file) => file.name === name)) fail('runtime_output_collision', `runtime outputs for pick ${pickId} overlap at ${name}`, { pickId, path: name });
      const bytes = Buffer.from(target, 'utf8');
      files.push({ name, relative: relativeToWorkspace, bytes, executable: false, type: 'symlink', linkTarget: target, kind: 'runtime', component: pickId, outputName: output.name });
      evidence.push({ name: `${output.name}/${relativeToSelection.replace(/^\.\//, '')}`, path: name, sha256: digestBytes(bytes), bytes: bytes.length, present: true });
      if (relativeToSelection === '.') entrypoints.push({ name: output.name, path: name, component: pickId });
      return;
    }
    if (stat.isDirectory()) {
      for (const child of readdirSync(candidate).sort(compareUtf16)) visit(path.join(candidate, child), `${relativeToWorkspace}/${child}`.replace(/^\//, ''), `${relativeToSelection}/${child}`.replace(/^\//, ''));
      return;
    }
    if (!stat.isFile()) fail('runtime_output_invalid', `runtime output ${output.name} contains a non-regular file`, { pickId, output: output.name, path: relativeToWorkspace });
    const bytes = readFileSync(candidate);
    const name = `${archiveRoot}/${relativeToWorkspace}`;
    if (files.some((file) => file.name === name)) fail('runtime_output_collision', `runtime outputs for pick ${pickId} overlap at ${name}`, { pickId, path: name });
    files.push({ name, relative: relativeToWorkspace, bytes, executable: (stat.mode & 0o111) !== 0 || executablePaths.has(relativeToWorkspace), kind: 'runtime', component: pickId, outputName: output.name });
    evidence.push({ name: `${output.name}/${relativeToSelection.replace(/^\.\//, '')}`, path: name, sha256: digestBytes(bytes), bytes: bytes.length, present: true });
    if (relativeToSelection === '.') entrypoints.push({ name: output.name, path: name, component: pickId });
  };
  const relative = slash(path.relative(workspace, root)) || '.';
  visit(root, relative === '.' ? '' : relative, '.');
  if (output.required !== false && files.length === 0) fail('runtime_output_missing', `required output ${output.name} is empty for pick ${pickId}`, { pickId, output: output.name, path: selectedPath });
  return { files, evidence, entrypoints };
}

function runtimeFilesForPick(workspace, pick, rootDirectory, mode, executablePaths = new Set()) {
  const selections = (pick.outputs ?? []).filter((output) => output.kind === undefined || output.kind === 'runtime');
  if (selections.length === 0) {
    if (EXECUTABLE_PICK_KINDS.has(pick.kind)) fail('runtime_output_missing', `runtime pick ${pick.id} declares no runtime output`, { pickId: pick.id });
    return { files: [], evidence: [], entrypoints: [], roots: [] };
  }
  const componentRoot = `${asArchivePath(rootDirectory)}/components/${pick.id}`;
  const archiveRoot = mode === 'runtime' ? componentRoot : `${componentRoot}/runtime`;
  const files = [];
  const evidence = [];
  const entrypoints = [];
  for (const output of selections) {
    const collected = collectOutputFiles(workspace, output.path, output, archiveRoot, pick.id, executablePaths);
    files.push(...collected.files);
    evidence.push(...collected.evidence);
    entrypoints.push(...collected.entrypoints);
  }
  ensureUniqueArchiveEntries(files, 'runtime_output_collision');
  return { files: files.sort((left, right) => compareUtf16(left.name, right.name)), evidence, entrypoints, roots: [archiveRoot] };
}

function buildWorkspaceParent(request) {
  const requested = request.execution?.workDirectory;
  if (requested === undefined) return os.tmpdir();
  const parent = path.resolve(requested);
  mkdirSync(parent, { recursive: true });
  return parent;
}

function prepareBuildWorkspace(root, pick, request) {
  const workspace = mkdtempSync(path.join(buildWorkspaceParent(request), `bitagent-compose-${pick.id}-`));
  copyTrackedFiles(root, workspace, pick.id);
  return workspace;
}

function componentResult(pick, files, lifecycle = {}, outputEvidence = []) {
  return {
    pickId: pick.id,
    role: pick.role,
    source: {
      ...(pick.source.repository ? { repository: pick.source.repository } : {}),
      ...(pick.source.commit ? { commit: pick.source.commit } : {}),
      ...(pick.source.treeDigest ? { treeDigest: pick.source.treeDigest } : {}),
    },
    status: 'succeeded',
    ...(lifecycle.build ? { build: lifecycle.build } : {}),
    ...(lifecycle.tests ? { tests: lifecycle.tests } : {}),
    outputs: [...outputEvidence, ...files.filter((file) => file.component === pick.id && file.outputName === undefined).map((file) => ({ name: file.relative, path: file.name, sha256: digestBytes(file.bytes), bytes: file.bytes.length, present: true }))],
  };
}

function dosDateTime(epoch) {
  const date = new Date(Math.max(315532800, Number.isFinite(epoch) ? epoch : 0) * 1000);
  const year = Math.min(2107, Math.max(1980, date.getUTCFullYear()));
  return { time: (date.getUTCSeconds() >> 1) | (date.getUTCMinutes() << 5) | (date.getUTCHours() << 11), date: date.getUTCDate() | ((date.getUTCMonth() + 1) << 5) | ((year - 1980) << 9) };
}

let crcTable;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = Array.from({ length: 256 }, (_, value) => { let crc = value; for (let bit = 0; bit < 8; bit += 1) crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1); return crc >>> 0; });
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export function verifyArchiveFile({ archivePath, into, expectedBundleDigest, expectedLockDigest, expectedManifestDigest, expectedRootDirectory, maxArchiveBytes } = {}) {
  const { archive, bytes, limits } = readArchiveBytes(archivePath, maxArchiveBytes);
  if (expectedBundleDigest && digestBytes(bytes) !== expectedBundleDigest) fail('bundle_digest_mismatch', 'archive digest differs from expected bundle digest');
  const entries = archiveParseZip(bytes, limits);
  const checked = archiveVerifyArchiveEntries(entries, { lockDigest: expectedLockDigest, manifestDigest: expectedManifestDigest, rootDirectory: expectedRootDirectory });
  const destination = path.resolve(into);
  if (existsSync(destination) && (!statSync(destination).isDirectory() || readdirSync(destination).length !== 0)) fail('archive_invalid', `extraction folder is not empty: ${destination}`);
  archiveExtractEntries(entries, destination);
  const proof = validateVerifiedBundle({ form: verifiedBundleForm, bundleId: checked.manifest.bundleId, bundleDigest: digestBytes(bytes), lockDigest: checked.lockDigest, manifestDigest: checked.manifestDigest, entrypoints: checked.manifest.entrypoints });
  return { proof, manifest: checked.manifest, lock: checked.lock, archivePath: archive, into: destination, bytes: bytes.length };
}

function archiveOutputPath(request, outDirectory) {
  const outputDirectory = path.resolve(outDirectory ?? path.dirname(request.output.archivePath));
  return path.isAbsolute(request.output.archivePath) ? request.output.archivePath : path.resolve(outputDirectory, request.output.archivePath);
}

function resultOutputPath(archivePath) {
  return archivePath.replace(/\.zip$/i, '.result.json');
}

function failedBundleResult(request, requestDigest, lockDigest, startedAt, error) {
  const finishedAt = new Date().toISOString();
  const diagnostic = {
    code: String(error?.code ?? 'compose_failed'),
    message: error instanceof Error ? error.message : String(error),
  };
  return validateBundleResult({
    form: 'bitagent.composition.bundle-result/1',
    resultId: `${request.lock.compositionId}-${requestDigest.slice(7, 19)}-failed`,
    status: 'failed',
    startedAt,
    finishedAt,
    compositionId: request.lock.compositionId,
    lockDigest,
    requestDigest,
    tool: toolInfo(),
    components: request.lock.picks.map((pick) => ({
      pickId: pick.id,
      role: pick.role,
      source: { ...(pick.source.repository ? { repository: pick.source.repository } : {}), ...(pick.source.commit ? { commit: pick.source.commit } : {}) },
      status: 'failed',
      outputs: [],
    })),
    diagnostics: [diagnostic],
    environment: machineFacts(),
    limitations: ['no archive was published'],
  });
}

export async function composeBundle({ request: requestValue, sources: sourcesValue, outDirectory, signal } = {}) {
  const startedAt = new Date().toISOString();
  if (signal !== undefined && (typeof signal !== 'object' || typeof signal.addEventListener !== 'function')) fail('execution_invalid', 'signal must be an AbortSignal');
  throwIfAborted(signal);
  const request = validateBundleRequest(requestValue);
  const requestDigest = digestBundleRequest(request);
  const lockDigest = digestLock(request.lock);
  const archivePath = archiveOutputPath(request, outDirectory);
  const resultPath = resultOutputPath(archivePath);
  const resultPreviouslyPublished = existsSync(resultPath);
  let temporary;
  let extraction;
  const workspaces = [];
  try {
    const sources = validateCompositionSources(sourcesValue);
    const { roots } = validateSourceRoots(request, sources);
    if (request.output.includeEvidence === true || request.output.includeTestReports === true) {
      fail('not-available-yet', 'evidence and test-report archive entries are not defined by the bundle manifest contract');
    }
    if (request.output.mode === 'source' && (request.build?.installDependencies || request.build?.runTests)) fail('not-available-yet', 'source mode does not install dependencies or run tests');
    if (request.output.mode === 'source' && request.execution?.network && request.execution.network !== 'off') fail('not-available-yet', 'source mode requires network off');
    if (request.build?.cleanCheckout === false) fail('not-available-yet', 'compose requires cleanCheckout to remain enabled');
    if (request.verification?.verifyGitCommit === false) fail('not-available-yet', 'compose requires verifyGitCommit to remain enabled');
    if (request.lock.inputs?.length) fail('not-available-yet', 'lock inputs are not materialized yet');
    planComposition(request.lock);
    const rootDirectory = asArchivePath(request.output.rootDirectory);
    const buildFacts = machineFacts();
    const pickedFiles = new Map();
    const pickedLifecycle = new Map();
    const pickedOutputEvidence = new Map();
    const pickedRoots = new Map();
    const entrypoints = [];
    for (const pick of request.lock.picks) {
      const root = roots.get(pick.id);
      if (pick.source.subdirectory !== undefined) fail('not-available-yet', `Git subdirectory picks are not materialized yet: ${pick.id}`);
      const actualCommit = gitHead(root);
      if (request.verification?.verifyGitCommit !== false && actualCommit !== pick.source.commit) fail('source_commit_mismatch', `pick ${pick.id} is at ${actualCommit}, expected ${pick.source.commit}`);
      if (request.build?.cleanCheckout !== false && hasDirtyWorktree(root)) fail('source_dirty', `pick ${pick.id} has a dirty work tree`);
      const declarations = validateDeclarations(root, pick);
      const sourceFiles = collectTrackedFiles(root, pick.id, request.output.rootDirectory, `${rootDirectory}/components/${pick.id}/source`);
      if (request.verification?.verifyTreeDigest && pick.source.treeDigest && treeDigest(sourceFiles) !== pick.source.treeDigest) fail('source_tree_mismatch', `pick ${pick.id} tree digest differs from the lock`);
      const files = request.output.mode === 'source' ? collectTrackedFiles(root, pick.id, request.output.rootDirectory) : [];
      const hasRuntimeSelection = (pick.outputs ?? []).some((output) => output.kind === undefined || output.kind === 'runtime');
      const runtimeMaterializationNeeded = request.output.mode !== 'source' && (EXECUTABLE_PICK_KINDS.has(pick.kind) || hasRuntimeSelection);
      const lifecycleNeeded = request.output.mode !== 'source' && (runtimeMaterializationNeeded || pick.buildProfile !== undefined || ((request.build?.installDependencies === true || request.build?.runTests === true) && EXECUTABLE_PICK_KINDS.has(pick.kind)));
      let lifecycle;
      if (lifecycleNeeded) {
        const workspace = prepareBuildWorkspace(root, pick, request);
        workspaces.push(workspace);
        lifecycle = await lifecycleForPick({ pick, targets: declarations.targets, workspace, request, facts: buildFacts.facts, signal });
        const executablePaths = new Set(sourceFiles.filter((file) => file.executable).map((file) => file.relative));
        const runtime = runtimeFilesForPick(workspace, pick, request.output.rootDirectory, request.output.mode, executablePaths);
        files.push(...runtime.files);
        pickedOutputEvidence.set(pick.id, runtime.evidence);
        pickedRoots.set(pick.id, runtime.roots);
        entrypoints.push(...runtime.entrypoints);
      }
      if (request.output.mode === 'runtime-and-source') {
        files.push(...sourceFiles);
        const sourceRoot = `${rootDirectory}/components/${pick.id}/source`;
        pickedRoots.set(pick.id, [...(pickedRoots.get(pick.id) ?? []), sourceRoot]);
      } else if (request.output.mode === 'source') {
        pickedRoots.set(pick.id, [`${rootDirectory}/components/${pick.id}`]);
      } else if (!pickedRoots.has(pick.id)) {
        pickedRoots.set(pick.id, [`${rootDirectory}/components/${pick.id}`]);
      }
      pickedFiles.set(pick.id, files.sort((left, right) => compareUtf16(left.name, right.name)));
      if (lifecycle) pickedLifecycle.set(pick.id, lifecycle);
    }
    const allSourceFiles = [...pickedFiles.values()].flat().sort((left, right) => compareUtf16(left.name, right.name));
    ensureUniqueArchiveEntries(allSourceFiles, 'archive_invalid');
    const lockBytes = bytesOf(request.lock);
    const lockName = `${rootDirectory}/lock.json`;
    const lockEntry = { name: lockName, bytes: lockBytes, executable: false, kind: 'metadata' };
    const platformName = `${rootDirectory}/runtime-platform.json`;
    const platformEntry = request.output.mode === 'source' ? undefined : { name: platformName, bytes: bytesOf(buildFacts), executable: false, kind: 'metadata' };
    const manifestFiles = [
      { path: lockName, size: lockBytes.length, sha256: digestBytes(lockBytes), kind: 'metadata', type: 'file' },
      ...(platformEntry ? [{ path: platformEntry.name, size: platformEntry.bytes.length, sha256: digestBytes(platformEntry.bytes), kind: 'metadata', type: 'file' }] : []),
      ...allSourceFiles.map((file) => ({ path: file.name, size: file.bytes.length, sha256: digestBytes(file.bytes), component: file.component, kind: file.kind, type: file.type ?? 'file', ...(file.type === 'symlink' ? { target: file.linkTarget } : {}) })),
    ].sort((left, right) => compareUtf16(left.path, right.path));
    const components = request.lock.picks.map((pick) => ({ pickId: pick.id, role: pick.role, kind: pick.kind, ...(pick.source.repository ? { repository: pick.source.repository } : {}), ...(pick.source.commit ? { commit: pick.source.commit } : {}), ...(pick.source.treeDigest ? { sourceDigest: pick.source.treeDigest } : {}), ...(pick.buildProfile ? { buildProfile: pick.buildProfile } : {}), outputRoots: pickedRoots.get(pick.id) ?? [`${rootDirectory}/components/${pick.id}`] }));
    const runtimeLimitations = request.output.mode === 'source'
      ? ['source-only bundle', 'dependencies are not installed', 'tests are not run']
      : [
        'runtime files are selected from declared output paths',
        'network off is advisory for composition commands and consumer network isolation is not enforced by this bundle',
        `runtime platform is ${buildFacts.facts.os}/${buildFacts.facts.architecture} with node ${buildFacts.facts.node}`,
        'consumer commands are not declared for directory outputs',
        'external runtime program needs are not represented in the manifest',
        'tests run in the isolated build workspace; archive reopening does not rerun them',
      ];
    if (request.output.mode === 'runtime-and-source') runtimeLimitations.push('source files are included alongside runtime files');
    const manifest = validateBundleManifest({ form: 'bitagent.composition.bundle/1', bundleId: `${request.lock.compositionId}-${lockDigest.slice(7, 23)}`, compositionId: request.lock.compositionId, family: request.lock.family, product: request.lock.product, lockDigest, tool: toolInfo(), mode: request.output.mode, components, files: manifestFiles, entrypoints: entrypoints.sort((left, right) => compareUtf16(left.name, right.name)), reproducibility: { mode: request.output.mode === 'source' ? 'portable-source' : 'host-runtime', deterministicArchive: true, sourceDateEpoch: request.build?.sourceDateEpoch ?? 0, environmentPinned: false, limitations: runtimeLimitations } });
    const manifestBytes = bytesOf(manifest);
    const manifestEntry = { name: `${rootDirectory}/manifest.json`, bytes: manifestBytes, executable: false, kind: 'manifest' };
    ensureUniqueArchiveEntries([lockEntry, ...(platformEntry ? [platformEntry] : []), ...allSourceFiles, manifestEntry]);
    const zipBytes = archiveWriteZip([lockEntry, ...(platformEntry ? [platformEntry] : []), ...allSourceFiles, manifestEntry], request.build?.sourceDateEpoch ?? 0, { maxArchiveBytes: request.verification?.maxArchiveBytes });
    mkdirSync(path.dirname(archivePath), { recursive: true });
    temporary = `${archivePath}.tmp-${process.pid}-${Date.now()}`;
    extraction = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-reopen-'));
    writeFileSync(temporary, zipBytes, { flag: 'wx' });
      verifyArchiveFile({ archivePath: temporary, into: extraction, expectedBundleDigest: digestBytes(zipBytes), expectedLockDigest: lockDigest, expectedManifestDigest: digestBytes(manifestBytes), expectedRootDirectory: request.output.rootDirectory, maxArchiveBytes: request.verification?.maxArchiveBytes });
    publishFile(temporary, archivePath);
    temporary = undefined;
    rmSync(extraction, { recursive: true, force: true });
    extraction = undefined;
    const finishedAt = new Date().toISOString();
    for (const workspace of workspaces) rmSync(workspace, { recursive: true, force: true });
    workspaces.length = 0;
    const result = validateBundleResult({ form: 'bitagent.composition.bundle-result/1', resultId: `${manifest.bundleId}-${requestDigest.slice(7, 19)}`, status: 'succeeded', startedAt, finishedAt, compositionId: request.lock.compositionId, lockDigest, requestDigest, tool: manifest.tool, archive: { path: archivePath, sha256: digestBytes(zipBytes), bytes: zipBytes.length, manifestDigest: digestBytes(manifestBytes) }, components: request.lock.picks.map((pick) => componentResult(pick, pickedFiles.get(pick.id) ?? [], pickedLifecycle.get(pick.id) ?? {}, pickedOutputEvidence.get(pick.id) ?? [])), diagnostics: [], environment: buildFacts, limitations: runtimeLimitations });
    writePublishedFile(resultPath, `${JSON.stringify(result, null, 2)}\n`);
    return { archivePath, resultPath, result, manifest, lockDigest, requestDigest };
  } catch (error) {
    // A failed compose must leave any previously published archive and result untouched.
    if (extraction) { try { rmSync(extraction, { recursive: true, force: true }); } catch { /* preserve original refusal */ } }
    if (temporary) { try { rmSync(temporary, { force: true }); } catch { /* preserve original refusal */ } }
    for (const workspace of workspaces) { try { rmSync(workspace, { recursive: true, force: true }); } catch { /* preserve the original refusal */ } }
    if (!resultPreviouslyPublished) try {
      const result = failedBundleResult(request, requestDigest, lockDigest, startedAt, error);
      writePublishedFile(resultPath, `${JSON.stringify(result, null, 2)}\n`);
      if (error && typeof error === 'object') {
        error.bundleResult = result;
        error.bundleResultPath = resultPath;
      }
    } catch { /* preserve the original refusal if diagnostics cannot be written */ }
    throw error;
  }
}

export { archiveWriteZip as writeZip, archiveParseZip as parseZip };
