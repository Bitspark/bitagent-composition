import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { canonicalizeBundleFacts } from '../data/pack/model.mjs';

/** A read-only capability for inspecting one materialized bundle tree. */
export class BundleInputError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'BundleInputError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const fail = (code, message, details = undefined) => { throw new BundleInputError(code, message, details); };

function isWithin(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function safeRelativePath(value, allowRoot = false) {
  if (typeof value !== 'string' || value.includes('\0') || /^[A-Za-z]:[\\/]/u.test(value) || value.startsWith('/') || value.startsWith('\\')) {
    fail('input_path_invalid', 'bundle input paths must be relative', { path: value });
  }
  const normalized = value.replaceAll('\\', '/');
  if (!allowRoot && (normalized === '' || normalized === '.')) fail('input_path_invalid', 'bundle input file paths must name a file', { path: value });
  const parts = normalized.split('/');
  if (parts.some((part) => part === '' || part === '..' || (part === '.' && normalized !== '.'))) fail('input_path_invalid', 'bundle input paths must not contain dot segments', { path: value });
  return normalized;
}

function regularDirectory(directory) {
  let entry;
  try { entry = lstatSync(directory); } catch (error) { fail('input_invalid', `bundle input directory does not exist: ${directory}`, { cause: error }); }
  if (entry.isSymbolicLink() || !entry.isDirectory()) fail('input_invalid', `bundle input root is not a regular directory: ${directory}`);
  return path.resolve(directory);
}

function regularEntry(root, relative, allowDirectory = false) {
  const normalized = safeRelativePath(relative, allowDirectory);
  const candidate = path.resolve(root, ...normalized.split('/').filter((part) => part !== '.'));
  if (!isWithin(root, candidate)) fail('input_path_invalid', 'bundle input path escapes its root', { path: relative });
  let cursor = root;
  const parts = normalized === '.' ? [] : normalized.split('/').filter((part) => part !== '.');
  for (let index = 0; index < parts.length; index += 1) {
    cursor = path.join(cursor, parts[index]);
    let parentEntry;
    try { parentEntry = lstatSync(cursor); } catch (error) { fail('input_missing', `bundle input path does not exist: ${relative}`, { path: relative, cause: error }); }
    if (parentEntry.isSymbolicLink()) fail('input_invalid', `bundle input contains a symbolic link at ${parts.slice(0, index + 1).join('/')}`, { path: relative });
    if (index < parts.length - 1 && !parentEntry.isDirectory()) fail('input_invalid', `bundle input path contains a non-directory segment: ${parts.slice(0, index + 1).join('/')}`, { path: relative });
  }
  let entry;
  try { entry = lstatSync(candidate); } catch (error) { fail('input_missing', `bundle input path does not exist: ${relative}`, { path: relative, cause: error }); }
  if (entry.isSymbolicLink()) fail('input_invalid', `bundle input contains a symbolic link at ${relative}`, { path: relative });
  if (!entry.isFile() && !(allowDirectory && entry.isDirectory())) fail('input_invalid', `bundle input path is not a regular file: ${relative}`, { path: relative });
  return { candidate, entry, relative: normalized };
}

function normalizeFacts(facts) {
  try { return Object.freeze(canonicalizeBundleFacts(facts)); }
  catch (error) { fail('input_facts_invalid', `bundle input facts are invalid: ${error instanceof Error ? error.message : String(error)}`); }
}

function createInput(directory, facts) {
  const root = regularDirectory(directory);
  const bundle = Object.freeze({ path: root, facts: normalizeFacts(facts) });
  const readFile = async (relative) => {
    const entry = regularEntry(root, relative);
    return readFileSync(entry.candidate);
  };
  const list = async (relative = '.') => {
    const entry = regularEntry(root, relative, true);
    const base = entry.candidate;
    return Object.freeze(readdirSync(base).sort().map((name) => {
      const child = path.join(base, name);
      const childEntry = lstatSync(child);
      if (childEntry.isSymbolicLink()) fail('input_invalid', `bundle input contains a symbolic link at ${name}`, { path: name });
      if (!childEntry.isFile() && !childEntry.isDirectory()) fail('input_invalid', `bundle input contains a non-file entry at ${name}`, { path: name });
      return Object.freeze({
        path: entry.relative === '.' ? name : `${entry.relative}/${name}`,
        type: childEntry.isDirectory() ? 'directory' : 'file',
        executable: childEntry.isFile() && (childEntry.mode & 0o111) !== 0,
      });
    }));
  };
  const child = (relative, childFacts = []) => {
    const entry = regularEntry(root, relative, true);
    if (!entry.entry.isDirectory()) fail('input_invalid', `bundle input child is not a directory: ${relative}`, { path: relative });
    return createInput(entry.candidate, childFacts);
  };
  return Object.freeze({ bundle, readFile, list, child });
}

/** Construct a read-only input capability for a materialized bundle. */
export function createBundleInput(bundle) {
  if (bundle === null || typeof bundle !== 'object' || typeof bundle.path !== 'string') fail('input_invalid', 'createBundleInput requires a materialized bundle handle');
  return createInput(bundle.path, bundle.facts);
}
