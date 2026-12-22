import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readlinkSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parseJson } from '../../data/json.mjs';
import { bundleManifestForm, validateBundleManifest } from '../../data/composition/model.mjs';
import { BundleOperationError } from '../archive-errors.mjs';

const digestBytes = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const slash = (value) => value.split(path.sep).join('/').replaceAll('\\', '/');

function treeFailure(code, message, details = undefined) {
  throw new BundleOperationError(code, message, details);
}

function readManifest(candidate) {
  try {
    const value = validateBundleManifest(parseJson(readFileSync(candidate, 'utf8'), candidate));
    return value.form === bundleManifestForm ? value : undefined;
  } catch {
    return undefined;
  }
}

function manifestCandidates(root, relative = '', output = []) {
  const folder = path.join(root, ...(relative ? relative.split('/') : []));
  for (const entry of readdirSync(folder, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
    const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isFile() && entry.name === 'manifest.json') output.push(path.join(root, ...childRelative.split('/')));
    else if (entry.isDirectory() && !entry.isSymbolicLink()) manifestCandidates(root, childRelative, output);
  }
  return output;
}

function findManifest(root) {
  const candidates = manifestCandidates(root);
  const valid = candidates.map((candidate) => ({ candidate, manifest: readManifest(candidate) })).filter((item) => item.manifest !== undefined);
  if (valid.length !== 1) treeFailure('tree_invalid', valid.length === 0 ? 'tree has no composition manifest.json' : 'tree has more than one composition manifest.json', { tree: root, candidates });
  return valid[0];
}

function inferArchivePrefix(manifest, manifestRelative) {
  const fromManifest = path.posix.dirname(manifestRelative);
  if (fromManifest !== '.') return fromManifest;
  const roots = manifest.components.flatMap((component) => component.outputRoots ?? []);
  const first = roots.find((value) => typeof value === 'string' && value.length > 0);
  if (first) return first;
  const firstFile = manifest.files.find((file) => file.path.includes('/'));
  return firstFile ? path.posix.dirname(firstFile.path) : '';
}

function walkFiles(root, prefix, output = new Map(), relative = '') {
  for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
    const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
    const child = path.join(root, ...childRelative.split('/'));
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      walkFiles(root, prefix, output, childRelative);
      continue;
    }
    const archivePath = prefix ? `${prefix}/${childRelative}` : childRelative;
    const stat = lstatSync(child);
    if (stat.isSymbolicLink()) {
      const target = slash(readlinkSync(child, 'utf8'));
      const bytes = Buffer.from(target, 'utf8');
      output.set(archivePath, { path: archivePath, type: 'symlink', target, size: bytes.length, sha256: digestBytes(bytes), executable: false });
    } else if (stat.isFile()) {
      const bytes = readFileSync(child);
      output.set(archivePath, { path: archivePath, type: 'file', size: bytes.length, sha256: digestBytes(bytes), executable: (stat.mode & 0o111) !== 0 });
    } else {
      treeFailure('tree_invalid', `tree contains unsupported entry ${archivePath}`, { path: archivePath });
    }
  }
  return output;
}

function expectedRoot(manifest, prefix) {
  const manifestPath = prefix ? `${prefix}/manifest.json` : 'manifest.json';
  return manifestPath;
}

function compareTree(manifest, actual, manifestPath) {
  const differences = [];
  const declared = new Map(manifest.files.map((file) => [file.path, file]));
  for (const file of manifest.files) {
    const item = actual.get(file.path);
    if (item === undefined) {
      differences.push({ kind: 'missing', path: file.path, expected: file });
      continue;
    }
    const expectedType = file.type ?? 'file';
    if (item.type !== expectedType) {
      differences.push({ kind: 'type', path: file.path, expected: expectedType, actual: item.type });
      continue;
    }
    if (item.size !== file.size) differences.push({ kind: 'size', path: file.path, expected: file.size, actual: item.size });
    if (item.sha256 !== file.sha256) differences.push({ kind: 'digest', path: file.path, expected: file.sha256, actual: item.sha256 });
    if (expectedType === 'symlink' && item.target !== file.target) differences.push({ kind: 'target', path: file.path, expected: file.target, actual: item.target });
    if (item.executable !== file.executable) differences.push({ kind: 'executable', path: file.path, expected: file.executable, actual: item.executable });
  }
  for (const [filePath, item] of actual) {
    if (filePath === manifestPath) continue;
    if (!declared.has(filePath)) differences.push({ kind: 'additional', path: filePath, actual: item });
  }
  return differences;
}

/** Compare an unpacked composition tree with its root manifest. */
export function verifyMaterializedTree({ treePath } = {}) {
  if (typeof treePath !== 'string' || treePath.trim() === '') treeFailure('tree_invalid', 'treePath must be a non-empty path');
  const root = path.resolve(treePath);
  if (!existsSync(root) || !lstatSync(root).isDirectory()) treeFailure('tree_invalid', `tree is not a directory: ${root}`);
  const { candidate, manifest } = findManifest(root);
  const manifestRelative = slash(path.relative(root, candidate));
  const prefix = inferArchivePrefix(manifest, manifestRelative);
  const actualRoot = path.dirname(candidate);
  const actual = walkFiles(actualRoot, prefix);
  const manifestPath = expectedRoot(manifest, prefix);
  const differences = compareTree(manifest, actual, manifestPath);
  if (differences.length > 0) {
    const summary = differences.map((difference) => `${difference.kind} ${difference.path}`).join(', ');
    treeFailure('tree_mismatch', `unpacked tree differs from manifest: ${summary}`, { differences, manifestPath: candidate, root });
  }
  return { ok: true, manifest, manifestPath: candidate, root, rootDirectory: prefix, files: manifest.files.length };
}

export { digestBytes };
