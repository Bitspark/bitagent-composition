import { cpSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canonicalizeBundleFacts, digestBundleDeclaration, validateBundleDeclaration } from './phase1.mjs';
import { createBundleInput } from './input.mjs';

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

function safeRelativePath(root, relative, allowRoot = false) {
  if (typeof relative !== 'string' || relative.includes('\0') || /^[A-Za-z]:[\\/]/u.test(relative) || relative.startsWith('/') || relative.startsWith('\\')) fail('context_path_invalid', 'context paths must be relative', { path: relative });
  const normalized = relative.replaceAll('\\', '/');
  if (!allowRoot && (normalized === '' || normalized === '.')) fail('context_path_invalid', 'context file paths must name a file', { path: relative });
  const parts = normalized.split('/');
  if (parts.some((part) => part === '' || part === '..' || (part === '.' && normalized !== '.'))) fail('context_path_invalid', 'context paths must not traverse or contain dot segments', { path: relative });
  const candidate = path.resolve(root, ...parts.filter((part) => part !== '.'));
  if (!isWithin(root, candidate)) fail('context_path_invalid', 'context path escapes its scope', { path: relative });
  return candidate;
}

function ensureDirectoryChain(root, directory) {
  let current = root;
  const relative = path.relative(root, directory);
  for (const part of relative === '' ? [] : relative.split(path.sep)) {
    current = path.join(current, part);
    if (existsSync(current)) {
      const entry = lstatSync(current);
      if (entry.isSymbolicLink() || !entry.isDirectory()) fail('context_path_invalid', `context directory is not a directory: ${current}`);
    } else mkdirSync(current);
  }
}

function createBundleOutput(root, registryRoot) {
  const mkdir = async (relative = '.') => {
    const directory = safeRelativePath(root, relative, true);
    ensureDirectoryChain(root, directory);
  };
  const writeFile = async (relative, bytes) => {
    const file = safeRelativePath(root, relative);
    ensureDirectoryChain(root, path.dirname(file));
    if (existsSync(file)) {
      const entry = lstatSync(file);
      if (entry.isSymbolicLink() || !entry.isFile()) fail('context_path_invalid', `context file is not a regular file: ${relative}`);
    }
    writeFileSync(file, Buffer.from(bytes));
  };
  const readFile = async (relative) => {
    const file = safeRelativePath(root, relative);
    const entry = lstatSync(file);
    if (entry.isSymbolicLink() || !entry.isFile()) fail('context_path_invalid', `context file is not a regular file: ${relative}`);
    return readFileSync(file);
  };
  const setExecutable = async (relative, executable) => {
    const file = safeRelativePath(root, relative);
    const entry = lstatSync(file);
    if (entry.isSymbolicLink() || !entry.isFile()) fail('context_path_invalid', `context file is not a regular file: ${relative}`);
    chmodSync(file, executable === true ? entry.mode | 0o111 : entry.mode & ~0o111);
  };
  const copy = async (bundle, relative = '.') => {
    if (!isRecord(bundle) || typeof bundle.path !== 'string') fail('context_bundle_invalid', 'context.copy requires a materialized bundle');
    const source = absoluteDirectory(bundle.path);
    if (!isWithin(registryRoot, source)) fail('context_bundle_invalid', 'context.copy source is outside the registry session');
    const destination = safeRelativePath(root, relative, true);
    if (isWithin(source, destination) || isWithin(destination, source)) fail('context_bundle_invalid', 'context.copy source overlaps its destination');
    ensureDirectoryChain(root, destination);
    copyTree(source, destination);
  };
  const newContext = (relative = '.') => {
    const directory = safeRelativePath(root, relative, true);
    ensureDirectoryChain(root, directory);
    return createBundleOutput(directory, registryRoot);
  };
  return Object.freeze({ mkdir, writeFile, readFile, setExecutable, copy, newContext });
}

function createBundleScope(root, registryRoot, inputBundle = undefined, writable = true) {
  const scope = {
    output: writable ? createBundleOutput(root, registryRoot) : undefined,
    input: inputBundle === undefined ? undefined : createBundleInput(inputBundle),
    newContext: undefined,
  };
  scope.newContext = (segment = '.') => {
    const directory = safeRelativePath(root, segment, true);
    if (writable) ensureDirectoryChain(root, directory);
    else {
      let entry;
      try { entry = lstatSync(directory); } catch (error) { fail('context_path_invalid', `context directory does not exist: ${segment}`, { path: segment, cause: error }); }
      if (entry.isSymbolicLink() || !entry.isDirectory()) fail('context_path_invalid', `context directory is not a directory: ${segment}`, { path: segment });
    }
    const childBundle = inputBundle === undefined ? undefined : { ...inputBundle, path: directory };
    return createBundleScope(directory, registryRoot, childBundle, writable);
  };
  return Object.freeze(scope);
}

function createBundleContext(scope, contextFactory) {
  let value;
  let initialized = false;
  return Object.freeze({
    context: () => {
      if (!initialized) {
        value = contextFactory(scope);
        initialized = true;
      }
      return value;
    },
    newContext: (segment = '.') => createBundleContext(scope.newContext(segment), contextFactory),
  });
}

function materializedBundle(value, expectedKind) {
  if (!isRecord(value) || !Object.prototype.hasOwnProperty.call(value, 'facts')) fail('materialization_invalid', 'implementation must return { facts }');
  if (Object.prototype.hasOwnProperty.call(value, 'kind') && value.kind !== expectedKind) fail('materialization_invalid', `implementation result kind must be ${expectedKind}`);
  let facts;
  try {
    facts = canonicalizeBundleFacts(value.facts);
  } catch (error) {
    fail('materialization_invalid', `implementation returned invalid materialized facts: ${error instanceof Error ? error.message : String(error)}`);
  }
  return facts;
}

function logicalBundle(value, expectedKind) {
  if (!isRecord(value) || value.kind !== expectedKind) fail('decomposition_invalid', `decomposer must return kind ${expectedKind}`);
  try {
    return freezeTree(validateBundleDeclaration(value));
  } catch (error) {
    fail('decomposition_invalid', `decomposer returned an invalid logical pack: ${error instanceof Error ? error.message : String(error)}`);
  }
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

  register(kind, implementation, contexts = undefined) {
    if (typeof kind !== 'string' || kind.trim() === '') fail('kind_invalid', 'bundle kind must be a non-empty string');
    if (!isRecord(implementation) || typeof implementation.compose !== 'function') fail('implementation_invalid', `kind ${kind} must supply compose(pack, context)`);
    const composeContext = typeof contexts === 'function'
      ? contexts
      : (isRecord(contexts) && typeof contexts.compose === 'function' ? contexts.compose : (scope) => scope.output);
    const decomposeContext = isRecord(contexts) && typeof contexts.decompose === 'function' ? contexts.decompose : (scope) => scope.input;
    if (typeof composeContext !== 'function' || typeof decomposeContext !== 'function') fail('context_factory_invalid', `kind ${kind} must supply context factories`);
    if (this.#implementations.has(kind)) fail('kind_duplicate', `bundle kind is already registered: ${kind}`);
    this.#implementations.set(kind, { implementation, composeContext, decomposeContext });
    return this;
  }

  recipeHash(declaration) {
    return digestBundleDeclaration(declaration);
  }

  async compose(declaration) {
    if (this.#closed) fail('registry_closed', 'bundle registry is closed');
    const canonical = freezeTree(validateBundleDeclaration(declaration));
    return this.#compose(this.#prepare(canonical), []);
  }

  async decompose(bundle) {
    if (this.#closed) fail('registry_closed', 'bundle registry is closed');
    return this.#decompose(bundle, []);
  }

  async #decompose(bundle, ancestors) {
    if (ancestors.some((entry) => entry.bundle === bundle)) fail('bundle_cycle', 'materialized bundle slots contain a cycle', { path: ancestors.map((entry) => entry.slot).filter(Boolean) });
    if (!isRecord(bundle) || typeof bundle.kind !== 'string' || typeof bundle.path !== 'string') fail('bundle_invalid', 'decompose requires a materialized bundle with kind and path');
    const root = absoluteDirectory(bundle.path);
    if (!isWithin(this.#recipeDirectory, root)) fail('bundle_invalid', 'decompose input must be a completed recipe in this registry session', { path: root });
    const registration = this.#implementations.get(bundle.kind);
    if (registration === undefined) fail('kind_unknown', `no bundle implementation is registered for ${bundle.kind}`, { kind: bundle.kind });
    if (typeof registration.implementation.decompose !== 'function') fail('implementation_invalid', `kind ${bundle.kind} does not supply decompose(pack, context)`);
    let facts;
    try { facts = canonicalizeBundleFacts(bundle.facts); }
    catch (error) { fail('bundle_invalid', `materialized bundle facts are invalid: ${error instanceof Error ? error.message : String(error)}`); }
    const materializedSlots = bundle.slots === undefined ? {} : bundle.slots;
    if (!isRecord(materializedSlots)) fail('bundle_invalid', 'materialized bundle slots must be an object');
    const slots = {};
    for (const [slot, child] of Object.entries(materializedSlots)) slots[slot] = await this.#decompose(child, [...ancestors, { bundle, slot }]);
    const pack = Object.freeze({ kind: bundle.kind, facts: freezeTree(facts), slots: freezeTree(slots) });
    try {
      const output = await registration.implementation.decompose(
        pack,
        createBundleContext(createBundleScope(root, this.sessionDirectory, { ...bundle, path: root, facts }, false), registration.decomposeContext),
      );
      return logicalBundle(output, bundle.kind);
    } catch (error) {
      if (error instanceof BundleRegistryError) throw error;
      fail('decomposition_failed', `bundle kind ${bundle.kind} failed: ${error instanceof Error ? error.message : String(error)}`, { kind: bundle.kind, cause: error });
    }
  }

  #prepare(canonical) {
    const registration = this.#implementations.get(canonical.kind);
    if (registration === undefined) fail('kind_unknown', `no bundle implementation is registered for ${canonical.kind}`, { kind: canonical.kind });
    const slots = {};
    for (const [slot, child] of Object.entries(canonical.slots)) slots[slot] = this.#prepare(child);
    return { declaration: canonical, implementation: registration.implementation, composeContext: registration.composeContext, slots, hash: digestBundleDeclaration(canonical) };
  }

  async #compose(prepared, ancestors) {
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
    const resolved = await Promise.all(Object.entries(prepared.slots).map(async ([slot, child]) => [slot, await this.#compose(child, [...ancestors, { hash: prepared.hash, slot }])]));
    const slots = Object.freeze(Object.fromEntries(resolved));
    const outputDirectory = mkdtempSync(path.join(this.#stagingDirectory, `${prepared.hash.slice(7, 19)}-output-`));
    try {
      let output;
      try {
        output = await prepared.implementation.compose(
          { kind: prepared.declaration.kind, facts: prepared.declaration.facts, slots },
          createBundleContext(createBundleScope(outputDirectory, this.sessionDirectory), prepared.composeContext),
        );
      } catch (error) {
        if (error instanceof BundleRegistryError) throw error;
        fail('materialization_failed', `bundle kind ${prepared.declaration.kind} failed: ${error instanceof Error ? error.message : String(error)}`, { kind: prepared.declaration.kind, recipeHash: prepared.hash, cause: error });
      }
      const facts = materializedBundle(output, prepared.declaration.kind);
      ensureSafeTree(outputDirectory);
      const destination = path.join(this.#recipeDirectory, prepared.hash.slice('sha256:'.length));
      if (isWithin(outputDirectory, destination) || isWithin(destination, outputDirectory)) fail('materialization_invalid', 'implementation output overlaps the registry destination', { source: outputDirectory, destination });
      const staging = mkdtempSync(path.join(this.#stagingDirectory, `${prepared.hash.slice(7, 19)}-`));
      try {
        copyTree(outputDirectory, staging);
        if (existsSync(destination)) rmSync(destination, { recursive: true, force: true });
        renameSync(staging, destination);
      } catch (error) {
        rmSync(staging, { recursive: true, force: true });
        throw error;
      }
      ensureSafeTree(destination);
      const finalPath = realpathSync(destination);
      const result = Object.freeze({ kind: prepared.declaration.kind, path: finalPath, facts: freezeTree(facts), slots });
      this.#completed.set(prepared.hash, result);
      return result;
    } finally {
      rmSync(outputDirectory, { recursive: true, force: true });
    }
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
