#!/usr/bin/env node
// This file is intentionally self-contained. It is copied into composition archives
// so a consumer can verify an unpacked tree before invoking a native program.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const slash = (value) => value.split(path.sep).join('/').replaceAll('\\', '/');
const digest = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const fail = (message, differences = []) => {
  process.stdout.write(`${JSON.stringify({ ok: false, code: 'tree_mismatch', message, differences })}\n`);
  process.exitCode = 1;
  throw new Error('__tree_verification_failed__');
};

const describeDifference = (difference) => {
  const { path, kind, expected, actual } = difference;
  if (kind === 'missing') return `${path}: file is missing`;
  if (kind === 'additional') return `${path}: additional file is present`;
  if (kind === 'executable') return `${path}: executable mark differs (expected ${String(expected)}, actual ${String(actual)})`;
  return `${path}: ${kind} differs (expected ${String(expected)}, actual ${String(actual)})`;
};

function manifestAt(candidate) {
  try {
    const manifest = JSON.parse(readFileSync(candidate, 'utf8'));
    return manifest?.form === 'bitagent.composition.bundle/1' && Array.isArray(manifest.files) ? manifest : undefined;
  } catch { return undefined; }
}

function manifestCandidates(root, output = []) {
  const direct = path.join(root, 'manifest.json');
  if (existsSync(direct)) {
    output.push(direct);
    return output;
  }
  for (const entry of readdirSync(root, { withFileTypes: true })) if (entry.isDirectory() && !entry.isSymbolicLink()) manifestCandidates(path.join(root, entry.name), output);
  return output;
}

function findManifest(root) {
  const candidates = manifestCandidates(root);
  const matches = candidates.map((candidate) => ({ candidate, manifest: manifestAt(candidate) })).filter((item) => item.manifest !== undefined);
  if (matches.length !== 1) throw new Error(matches.length === 0 ? 'tree has no composition manifest.json' : 'tree has more than one composition manifest.json');
  return matches[0];
}

function prefixFor(manifest, relativeManifest) {
  const fromManifest = path.posix.dirname(relativeManifest);
  if (fromManifest !== '.') return fromManifest;
  const firstRoot = (manifest.components ?? []).flatMap((component) => component.outputRoots ?? []).find((value) => typeof value === 'string' && value.length > 0);
  if (firstRoot) {
    const marker = firstRoot.indexOf('/components/');
    return marker >= 0 ? firstRoot.slice(0, marker) : firstRoot;
  }
  const firstFile = manifest.files.find((file) => file.path.includes('/'));
  return firstFile ? firstFile.path.split('/')[0] : '';
}

function walk(root, prefix, output = new Map(), relative = '') {
  for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
    const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
    const child = path.join(root, ...childRelative.split('/'));
    if (entry.isDirectory() && !entry.isSymbolicLink()) { walk(root, prefix, output, childRelative); continue; }
    const archivePath = prefix ? `${prefix}/${childRelative}` : childRelative;
    const stat = lstatSync(child);
    if (stat.isSymbolicLink()) {
      const target = slash(readlinkSync(child, 'utf8'));
      const bytes = Buffer.from(target, 'utf8');
      output.set(archivePath, { type: 'symlink', target, size: bytes.length, sha256: digest(bytes), executable: false });
    } else if (stat.isFile()) {
      const bytes = readFileSync(child);
      output.set(archivePath, { type: 'file', size: bytes.length, sha256: digest(bytes), executable: (stat.mode & 0o111) !== 0 });
    } else throw new Error(`tree contains unsupported entry ${archivePath}`);
  }
  return output;
}

try {
  const supplied = process.argv[2];
  const scriptRoot = fileURLToPath(new URL('.', import.meta.url));
  const root = path.resolve(supplied ?? scriptRoot);
  if (!existsSync(root) || !lstatSync(root).isDirectory()) throw new Error(`tree is not a directory: ${root}`);
  const { candidate, manifest } = findManifest(root);
  const relativeManifest = slash(path.relative(root, candidate));
  const prefix = prefixFor(manifest, relativeManifest);
  const directBundleRoot = relativeManifest === 'manifest.json';
  const actual = walk(root, directBundleRoot ? prefix : '');
  const manifestPath = directBundleRoot ? (prefix ? `${prefix}/manifest.json` : 'manifest.json') : relativeManifest;
  const declared = new Map(manifest.files.map((file) => [file.path, file]));
  const differences = [];
  for (const file of manifest.files) {
    const item = actual.get(file.path);
    if (!item) { differences.push({ kind: 'missing', path: file.path, expected: file }); continue; }
    const expectedType = file.type ?? 'file';
    if (item.type !== expectedType) { differences.push({ kind: 'type', path: file.path, expected: expectedType, actual: item.type }); continue; }
    if (item.size !== file.size) differences.push({ kind: 'size', path: file.path, expected: file.size, actual: item.size });
    if (item.sha256 !== file.sha256) differences.push({ kind: 'digest', path: file.path, expected: file.sha256, actual: item.sha256 });
    if (expectedType === 'symlink' && item.target !== file.target) differences.push({ kind: 'target', path: file.path, expected: file.target, actual: item.target });
    if (item.executable !== file.executable) differences.push({ kind: 'executable', path: file.path, expected: file.executable, actual: item.executable });
  }
  for (const [filePath, item] of actual) if (filePath !== manifestPath && !declared.has(filePath)) differences.push({ kind: 'additional', path: filePath, actual: item });
  if (differences.length > 0) fail(`unpacked tree differs from manifest: ${differences.map(describeDifference).join('; ')}`, differences);
  process.stdout.write(`${JSON.stringify({ ok: true, form: manifest.form, bundleId: manifest.bundleId, files: manifest.files.length })}\n`);
} catch (error) {
  if (error?.message !== '__tree_verification_failed__') fail(error instanceof Error ? error.message : String(error));
}
