import { cpSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { digestBundleDeclaration, validateBundleDeclaration } from './phase1.mjs';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function freezeTree(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Array.isArray(value) ? value : Object.values(value)) freezeTree(child);
    Object.freeze(value);
  }
  return value;
}

export class BundleRegistryError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'BundleRegistryError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const fail = (code, message, details = undefined) => { throw new BundleRegistryError(code, message, details); };

function isWithin(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function ensureSafeTree(root, pathText = root) {
  const entry = lstatSync(root);
  if (entry.isSymbolicLink()) fail('materialization_invalid', `bundle output contains a symbolic link at ${pathText}`, { path: pathText });
  if (entry.isDirectory()) {
    for (const child of readdirSync(root)) ensureSafeTree(path.join(root, child), path.join(pathText, child));
    return;
  }
  if (!entry.isFile()) fail('materialization_invalid', `bundle output contains a non-file entry at ${pathText}`, { path: pathText });
}

function copyTree(source, destination) {
  mkdirSync(destination, { recursive: true });
  for (const name of readdirSync(source)) {
    const from = path.join(source, name);
    const to = path.join(destination, name);
    const entry = lstatSync(from);
    if (entry.isSymbolicLink()) fail('materialization_invalid', `bundle output contains a symbolic link at ${from}`, { path: from });
    if (entry.isDirectory()) copyTree(from, to);
    else if (entry.isFile()) {
      cpSync(from, to, { force: false, errorOnExist: false });
      chmodSync(to, entry.mode & 0o7777);
    } else fail('materialization_invalid', `bundle output contains a non-file entry at ${from}`, { path: from });
  }
}

function absoluteDirectory(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) fail('materialization_invalid', 'implementation must return an absolute bundle directory');
  if (!existsSync(value) || !statSync(value).isDirectory() || lstatSync(value).isSymbolicLink()) fail('materialization_invalid', `implementation returned no bundle directory: ${value}`);
  return path.resolve(value);
}

export class BundleRegistry {
  #implementations = new Map();
  #completed = new Map();
  #inFlight = new Map();
  #closed = false;
  #ownsSession;
  #recipeDirectory;
  #stagingDirectory;

  constructor({ sessionDirectory = undefined } = {}) {
    if (sessionDirectory === undefined) {
      this.sessionDirectory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-bundle-session-'));
      this.#ownsSession = true;
    } else {
      if (typeof sessionDirectory !== 'string' || !path.isAbsolute(sessionDirectory)) fail('session_invalid', 'sessionDirectory must be absolute');
      this.sessionDirectory = path.resolve(sessionDirectory);
      mkdirSync(this.sessionDirectory, { recursive: true });
      this.#ownsSession = false;
    }
    this.#recipeDirectory = path.join(this.sessionDirectory, 'recipes');
    this.#stagingDirectory = path.join(this.sessionDirectory, '.staging');
    mkdirSync(this.#recipeDirectory, { recursive: true });
    mkdirSync(this.#stagingDirectory, { recursive: true });
  }

  register(kind, implementation) {
    if (typeof kind !== 'string' || kind.trim() === '') fail('kind_invalid', 'bundle kind must be a non-empty string');
    if (!isRecord(implementation) || typeof implementation.materialize !== 'function') fail('implementation_invalid', `kind ${kind} must supply materialize(facts, slots)`);
    if (this.#implementations.has(kind)) fail('kind_duplicate', `bundle kind is already registered: ${kind}`);
    this.#implementations.set(kind, implementation);
    return this;
  }

  recipeHash(declaration) {
    return digestBundleDeclaration(declaration);
  }

  async bundle(declaration) {
    if (this.#closed) fail('registry_closed', 'bundle registry is closed');
    const canonical = freezeTree(validateBundleDeclaration(declaration));
    return this.#materialize(this.#prepare(canonical), []);
  }

  async materialize(declaration) {
    return this.bundle(declaration);
  }

  #prepare(canonical) {
    const implementation = this.#implementations.get(canonical.kind);
    if (implementation === undefined) fail('kind_unknown', `no bundle implementation is registered for ${canonical.kind}`, { kind: canonical.kind });
    const slots = {};
    for (const [slot, child] of Object.entries(canonical.slots)) slots[slot] = this.#prepare(child);
    return { declaration: canonical, implementation, slots, hash: digestBundleDeclaration(canonical) };
  }

  async #materialize(prepared, ancestors) {
    const cycleAt = ancestors.findIndex((entry) => entry.hash === prepared.hash);
    if (cycleAt !== -1) fail('bundle_cycle', `bundle recipe cycle through ${prepared.hash}`, { path: ancestors.slice(cycleAt).map((entry) => entry.slot).filter(Boolean) });
    const completed = this.#completed.get(prepared.hash);
    if (completed !== undefined) return completed;
    const inFlight = this.#inFlight.get(prepared.hash);
    if (inFlight !== undefined) return inFlight;
    const promise = this.#build(prepared, ancestors);
    this.#inFlight.set(prepared.hash, promise);
    try { return await promise; }
    finally { if (this.#inFlight.get(prepared.hash) === promise) this.#inFlight.delete(prepared.hash); }
  }

  async #build(prepared, ancestors) {
    const resolved = await Promise.all(Object.entries(prepared.slots).map(async ([slot, child]) => [slot, await this.#materialize(child, [...ancestors, { hash: prepared.hash, slot }])]));
    const slots = Object.freeze(Object.fromEntries(resolved));
    let output;
    try {
      output = await prepared.implementation.materialize(prepared.declaration.facts, slots);
    } catch (error) {
      if (error instanceof BundleRegistryError) throw error;
      fail('materialization_failed', `bundle kind ${prepared.declaration.kind} failed: ${error instanceof Error ? error.message : String(error)}`, { kind: prepared.declaration.kind, recipeHash: prepared.hash, cause: error });
    }
    const source = absoluteDirectory(output);
    ensureSafeTree(source);
    const destination = path.join(this.#recipeDirectory, prepared.hash.slice('sha256:'.length));
    if (path.resolve(source) !== path.resolve(destination)) {
      if (isWithin(source, destination) || isWithin(destination, source)) fail('materialization_invalid', 'implementation output overlaps the registry destination', { source, destination });
      const staging = mkdtempSync(path.join(this.#stagingDirectory, `${prepared.hash.slice(7, 19)}-`));
      try {
        copyTree(source, staging);
        if (existsSync(destination)) rmSync(destination, { recursive: true, force: true });
        renameSync(staging, destination);
      } catch (error) {
        rmSync(staging, { recursive: true, force: true });
        throw error;
      }
    }
    ensureSafeTree(destination);
    const finalPath = realpathSync(destination);
    this.#completed.set(prepared.hash, finalPath);
    return finalPath;
  }

  close() {
    if (this.#closed) return;
    if (this.#inFlight.size > 0) fail('registry_busy', 'cannot close a registry with materializations in flight');
    this.#closed = true;
    if (this.#ownsSession) rmSync(this.sessionDirectory, { recursive: true, force: true });
  }

  dispose() {
    this.close();
  }
}

export function createBundleRegistry(options) {
  return new BundleRegistry(options);
}
