import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../data/json.mjs';
import { DataPackError } from '../core/registry.mjs';
import { BundleOperationError } from '../providers/archive-errors.mjs';
import { bundleManifestV2Form } from './registry.mjs';
import { normalizeBundleSteps } from './steps.mjs';

const fail = (message, details = undefined) => { throw new DataPackError('manifest_invalid', message, details); };
const digestBytes = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const compareText = (left, right) => left < right ? -1 : left > right ? 1 : 0;
const safePath = (value) => {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/u.test(value) || value.split('/').some((part) => part === '' || part === '.' || part === '..')) fail(`unsafe v2 manifest path ${value}`);
  return value;
};
const producerPath = (value) => {
  if (!Array.isArray(value) || value.length % 2 !== 0 || value.some((segment, index) => index % 2 === 0 ? typeof segment !== 'string' || segment.length === 0 : !Number.isInteger(segment) || segment < 0)) fail('manifest_invalid', 'file producer path must alternate slot and index');
  return value;
};
const originRecord = (value, knownKinds, steps) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || typeof value.type !== 'string') fail('manifest file origin is invalid');
  if (value.type === 'committed') {
    if (Object.keys(value).some((key) => !['type', 'pick', 'commit', 'blob'].includes(key)) || typeof value.pick !== 'string' || value.pick.length === 0 || typeof value.commit !== 'string' || value.commit.length === 0 || typeof value.blob !== 'string' || value.blob.length === 0) fail('manifest committed origin is invalid');
    return;
  }
  if (value.type === 'step') {
    if (Object.keys(value).some((key) => !['type', 'name', 'kind'].includes(key)) || typeof value.name !== 'string' || value.name.length === 0 || typeof value.kind !== 'string' || !knownKinds.has(value.kind) || !steps.some((step) => step.name === value.name && step.kind === value.kind)) fail('manifest step origin is invalid');
    return;
  }
  if (value.type === 'handed') {
    const allowed = ['type', 'name', 'digest', 'commit', 'blob'];
    if (Object.keys(value).some((key) => !allowed.includes(key)) || typeof value.name !== 'string' || value.name.length === 0 || !/^sha256:[0-9a-f]{64}$/u.test(value.digest ?? '') || ((value.commit === undefined) !== (value.blob === undefined)) || (value.commit !== undefined && (typeof value.commit !== 'string' || value.commit.length === 0 || typeof value.blob !== 'string' || value.blob.length === 0))) fail('manifest handed origin is invalid');
    return;
  }
  fail('manifest file origin type is invalid');
};
const packagePath = (value) => {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/u.test(value) || value.split('/').some((part) => part === '' || part === '.' || part === '..')) fail('manifest_invalid', `unsafe package file path ${value}`);
  return value;
};

const slash = (value) => value.split(path.sep).join('/').replaceAll('\\', '/');

function treeFailure(code, message, details = undefined) {
  throw new BundleOperationError(code, message, details);
}

function readCanonicalTreeJson(file, label) {
  let bytes;
  try { bytes = readFileSync(file); } catch (error) { treeFailure('tree_invalid', `${label} is missing`, { path: file, cause: error }); }
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); } catch (error) { treeFailure('tree_invalid', `${label} is invalid JSON`, { path: file, cause: error }); }
  if (Buffer.compare(Buffer.from(canonicalJson(value), 'utf8'), bytes) !== 0) treeFailure('tree_invalid', `${label} is not canonical JSON`, { path: file });
  return value;
}

function walkTree(directory, output = new Map(), relative = '') {
  if (!existsSync(directory)) return output;
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) treeFailure('tree_invalid', `v2 tree payload is not a directory: ${directory}`);
  for (const entry of readdirSync(path.join(directory, relative), { withFileTypes: true }).sort((left, right) => compareText(left.name, right.name))) {
    const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
    const child = path.join(directory, ...childRelative.split('/'));
    const itemPath = slash(childRelative);
    const childStat = lstatSync(child);
    if (childStat.isDirectory() && !childStat.isSymbolicLink()) {
      walkTree(directory, output, childRelative);
      continue;
    }
    if (childStat.isSymbolicLink()) {
      const target = slash(readlinkSync(child, 'utf8'));
      const bytes = Buffer.from(target, 'utf8');
      output.set(itemPath, { bytes, type: 'symlink', target, executable: false });
      continue;
    }
    if (!childStat.isFile()) treeFailure('tree_invalid', `v2 tree contains unsupported entry ${itemPath}`, { path: itemPath });
    output.set(itemPath, { bytes: readFileSync(child), type: 'file', executable: (childStat.mode & 0o111) !== 0 });
  }
  return output;
}

function verifyPackages(packages, descriptors) {
  if (packages === undefined) return;
  if (!Array.isArray(packages)) fail('manifest.packages must be an array');
  const knownFiles = new Set(descriptors.keys());
  const owned = new Map();
  let previous;
  for (const [index, packageInfo] of packages.entries()) {
    if (packageInfo === null || typeof packageInfo !== 'object' || Array.isArray(packageInfo)) fail(`manifest.packages[${index}] is invalid`);
    if (Object.keys(packageInfo).some((key) => !['address', 'name', 'version', 'integrity', 'files'].includes(key))) fail(`manifest.packages[${index}] has unknown fields`);
    for (const field of ['address', 'name', 'version', 'integrity']) if (typeof packageInfo[field] !== 'string' || packageInfo[field].trim() === '') fail(`manifest.packages[${index}].${field} must be a non-empty string`);
    if (previous !== undefined && packageInfo.address < previous) fail('manifest packages must be sorted by address');
    previous = packageInfo.address;
    if (!Array.isArray(packageInfo.files) || packageInfo.files.length === 0) fail(`manifest.packages[${index}].files must contain at least one path`);
    let lastFile;
    for (const [fileIndex, fileValue] of packageInfo.files.entries()) {
      const file = packagePath(fileValue);
      if (lastFile !== undefined && file <= lastFile) fail(`manifest.packages[${index}].files must be sorted and unique`);
      lastFile = file;
      if (!knownFiles.has(file)) fail(`manifest.packages[${index}] references unknown file ${file}`);
      if (owned.has(file)) fail(`manifest file ${file} is assigned to multiple packages`);
      owned.set(file, packageInfo.address);
    }
  }
}

function describeDifference(difference) {
  const { path, kind, expected, actual } = difference;
  if (kind === 'missing') return `${path}: file is missing`;
  if (kind === 'additional') return `${path}: additional file is present`;
  if (kind === 'executable') return `${path}: executable mark differs (expected ${String(expected)}, actual ${String(actual)})`;
  return `${path}: ${kind} differs (expected ${String(expected)}, actual ${String(actual)})`;
}

/** Verify v2 file descriptors against already-read entries without loading any producer kind. */
export function verifyBundleManifestV2(manifest, entries) {
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest) || manifest.form !== bundleManifestV2Form) fail('manifest.form must be bitspark.bundle-manifest/2');
  if (!/^sha256:[0-9a-f]{64}$/.test(manifest.root) || !/^sha256:[0-9a-f]{64}$/.test(manifest.lockDigest)) fail('manifest root and lockDigest must be sha256 digests');
  if (!Array.isArray(manifest.kinds) || !Array.isArray(manifest.files) || (manifest.inputs !== undefined && !Array.isArray(manifest.inputs))) fail('manifest kinds and files must be arrays');
  const steps = normalizeBundleSteps(manifest.steps ?? []);
  const kinds = new Set(manifest.kinds.map((kind) => kind?.name));
  for (const step of steps) if (!kinds.has(step.kind)) fail(`manifest step kind is absent from manifest kinds: ${step.kind}`);
  const knownKinds = new Set(manifest.kinds.map((kind) => kind?.name));
  const differences = [];
  const checkSet = (field, values, supplied, role) => {
    const descriptors = new Map();
    let previous;
    for (const [index, descriptor] of values.entries()) {
      if (descriptor === null || typeof descriptor !== 'object' || descriptor.type === undefined) fail(`manifest.${field}[${index}] is invalid`);
      const path = safePath(descriptor.path);
      if (previous !== undefined && compareText(previous, path) >= 0) fail(`manifest ${field} must be sorted by path`);
      previous = path;
      if (descriptors.has(path) || !Number.isSafeInteger(descriptor.size) || descriptor.size < 0 || !/^sha256:[0-9a-f]{64}$/.test(descriptor.sha256) || typeof descriptor.kind !== 'string' || !knownKinds.has(descriptor.kind) || descriptor.role !== role || typeof descriptor.executable !== 'boolean' || descriptor.producer === null || typeof descriptor.producer !== 'object' || descriptor.producer.kind !== descriptor.kind || !Array.isArray(descriptor.producer.path)) fail(`manifest.${field}[${index}] is invalid`);
      producerPath(descriptor.producer.path);
      originRecord(descriptor.origin, knownKinds, steps);
      if (descriptor.type !== 'file' && descriptor.type !== 'symlink') fail(`manifest.${field}[${index}].type is invalid`);
      if (descriptor.type === 'symlink' && typeof descriptor.target !== 'string') fail(`manifest.${field}[${index}].target is required`);
      descriptors.set(path, descriptor);
    }
    const actual = supplied instanceof Map ? supplied : new Map(Object.entries(supplied ?? {}));
    for (const [path, descriptor] of descriptors) {
      const entry = actual.get(path);
      if (entry === undefined) {
        differences.push({ kind: 'missing', path, expected: descriptor });
        continue;
      }
      const bytes = entry.bytes instanceof Uint8Array ? entry.bytes : Buffer.from(entry.bytes ?? []);
      const type = entry.type ?? 'file';
      if (type !== descriptor.type) differences.push({ kind: 'type', path, expected: descriptor.type, actual: type });
      if (bytes.length !== descriptor.size) differences.push({ kind: 'size', path, expected: descriptor.size, actual: bytes.length });
      const actualDigest = digestBytes(bytes);
      if (actualDigest !== descriptor.sha256) differences.push({ kind: 'digest', path, expected: descriptor.sha256, actual: actualDigest });
      const executable = Boolean(entry.executable);
      if (executable !== descriptor.executable) differences.push({ kind: 'executable', path, expected: descriptor.executable, actual: executable });
      if (descriptor.type === 'symlink' && entry.target !== descriptor.target) differences.push({ kind: 'target', path, expected: descriptor.target, actual: entry.target });
    }
    for (const [path, entry] of actual) if (!descriptors.has(path)) differences.push({ kind: 'additional', path, actual: entry });
    return descriptors;
  };
  const suppliedOutputs = entries instanceof Map ? entries : (entries?.outputs ?? entries);
  const suppliedInputs = entries instanceof Map ? new Map() : (entries?.inputs ?? new Map());
  const outputDescriptors = checkSet('files', manifest.files, suppliedOutputs, 'output');
  const inputDescriptors = checkSet('inputs', manifest.inputs ?? [], suppliedInputs, 'input');
  const descriptors = new Map([...outputDescriptors, ...inputDescriptors]);
  if (descriptors.size !== outputDescriptors.size + inputDescriptors.size) fail('manifest files and inputs contain duplicate paths');
  verifyPackages(manifest.packages, descriptors);
  if (differences.length > 0) {
    fail(`manifest files differ: ${differences.map(describeDifference).join('; ')}`, { differences });
  }
  return Object.freeze(JSON.parse(canonicalJson(manifest)));
}

/** Verify an unpacked v2 archive tree without loading any producer codecs. */
export function verifyMaterializedTreeV2({ treePath } = {}) {
  if (typeof treePath !== 'string' || treePath.trim() === '') treeFailure('tree_invalid', 'treePath must be a non-empty path');
  const root = path.resolve(treePath);
  if (!existsSync(root) || !lstatSync(root).isDirectory()) treeFailure('tree_invalid', `tree is not a directory: ${root}`);
  const archivePath = path.join(root, 'bundle-archive.json');
  const declarationPath = path.join(root, 'bundle-declaration.json');
  const manifestPath = path.join(root, 'bundle-manifest.json');
  const archive = readCanonicalTreeJson(archivePath, 'bundle-archive.json');
  const declaration = readCanonicalTreeJson(declarationPath, 'bundle-declaration.json');
  const manifest = readCanonicalTreeJson(manifestPath, 'bundle-manifest.json');
  if (archive.form !== 'bitspark.bundle-archive/2' || archive.format !== 'zip') treeFailure('tree_invalid', 'bundle-archive.json has an invalid v2 form', { path: archivePath });
  if (declaration.form !== 'bitspark.bundle-declaration/2') treeFailure('tree_invalid', 'bundle-declaration.json has an invalid v2 form', { path: declarationPath });
  if (manifest.form !== bundleManifestV2Form) treeFailure('tree_invalid', 'bundle-manifest.json has an invalid v2 form', { path: manifestPath });
  if (archive.declaration !== 'bundle-declaration.json' || archive.manifest !== 'bundle-manifest.json' || archive.root !== manifest.root || archive.lockDigest !== manifest.lockDigest || canonicalJson(archive.files ?? []) !== canonicalJson(manifest.files ?? []) || canonicalJson(archive.inputs ?? []) !== canonicalJson(manifest.inputs ?? []) || canonicalJson(archive.packages ?? []) !== canonicalJson(manifest.packages ?? []) || canonicalJson(archive.steps ?? []) !== canonicalJson(manifest.steps ?? [])) {
    treeFailure('tree_invalid', 'v2 tree metadata does not match its manifest', { path: archivePath });
  }
  const allowed = new Set(['bundle-archive.json', 'bundle-declaration.json', 'bundle-manifest.json', 'bundle', 'bundle-inputs']);
  const extras = readdirSync(root).filter((entry) => !allowed.has(entry));
  if (extras.length > 0) treeFailure('tree_invalid', `v2 tree contains an unaccounted entry: ${extras.join(', ')}`, { entries: extras });
  const outputs = walkTree(path.join(root, 'bundle'));
  const inputs = walkTree(path.join(root, 'bundle-inputs'));
  try {
    verifyBundleManifestV2(manifest, { outputs, inputs });
  } catch (error) {
    if (error?.code === 'manifest_invalid') throw new BundleOperationError('tree_mismatch', error.message, error.details, { cause: error });
    throw error;
  }
  return Object.freeze({ ok: true, form: bundleManifestV2Form, root, manifestPath, files: manifest.files.length, inputs: (manifest.inputs ?? []).length, manifest });
}

export const verifyTreeV2 = verifyBundleManifestV2;
