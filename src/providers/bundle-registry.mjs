import { cpSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canonicalJson, canonicalizeBundleFacts, digestBundleDeclaration, validateBundleDeclaration, validateDataPackContract, validateKindSlotSchema } from '../data/model.mjs';
import { createBundleInput } from './bundle-input.mjs';
import { DataPackRegistry } from '../core/registry.mjs';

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
const throwIfAborted = (operation) => {
  if (operation?.signal?.aborted) fail('operation_cancelled', 'bundle operation was cancelled');
};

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

function createBundleOutput(root, registryRoot, resolveBundle = undefined, operation = undefined) {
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
    const resolvedBundle = typeof resolveBundle === 'function' ? resolveBundle(bundle) : bundle;
    if (!isRecord(resolvedBundle) || typeof resolvedBundle.path !== 'string') fail('context_bundle_invalid', 'context.copy requires a materialized bundle');
    const source = absoluteDirectory(resolvedBundle.path);
    if (!isWithin(registryRoot, source)) fail('context_bundle_invalid', 'context.copy source is outside the registry session');
    const destination = safeRelativePath(root, relative, true);
    if (isWithin(source, destination) || isWithin(destination, source)) fail('context_bundle_invalid', 'context.copy source overlaps its destination');
    ensureDirectoryChain(root, destination);
    copyTree(source, destination);
  };
  const newContext = (relative = '.') => {
    const directory = safeRelativePath(root, relative, true);
    ensureDirectoryChain(root, directory);
    return createBundleOutput(directory, registryRoot, resolveBundle, operation);
  };
  return Object.freeze({ mkdir, writeFile, readFile, setExecutable, copy, newContext, signal: operation?.signal, acquire: operation?.acquire, defer: operation?.defer });
}

function createBundleScope(root, registryRoot, inputBundle = undefined, writable = true, operation = undefined, resolveBundle = undefined, nodePath = []) {
  const scope = {
    output: writable ? createBundleOutput(root, registryRoot, resolveBundle, operation) : undefined,
    input: inputBundle === undefined ? undefined : createBundleInput(inputBundle),
    signal: operation?.signal,
    acquire: operation?.acquire,
    defer: operation?.defer,
    operation,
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
    return createBundleScope(directory, registryRoot, childBundle, writable, operation, resolveBundle, nodePath);
  };
  return Object.freeze(scope);
}

function createBundleContext(scope, contextFactory, meta) {
  let value;
  let initialized = false;
  return Object.freeze({
    context: () => {
      if (!initialized) {
        value = contextFactory(scope, meta);
        initialized = true;
      }
      return value;
    },
    newContext: (segment = '.') => createBundleContext(scope.newContext(segment), contextFactory, meta),
    // The context wrapper is also the operation's capability boundary. Domain
    // providers can acquire scoped services and register cleanup without
    // reaching into registry internals or relying on a global environment.
    signal: scope.signal,
    path: Object.freeze([...(meta?.path ?? [])]),
    acquire: scope.acquire,
    defer: scope.defer,
  });
}

function nodeMetadata(operation, nodePath, signal) {
  return Object.freeze({
    operation,
    path: Object.freeze([...nodePath]),
    signal,
  });
}

/**
 * Creates one lifetime for a root compose or decompose operation. Contexts
 * expose the synchronous capability methods from this scope, while cleanup
 * remains owned by the registry and runs in reverse registration order.
 */
function normalizeCapabilityProviders(value) {
  if (value === undefined) return new Map();
  if (value === null || typeof value[Symbol.iterator] !== 'function') fail('capability_invalid', 'capabilityProviders must be an iterable map of [token, provider] entries');
  const providers = new Map();
  for (const entry of value) {
    if (!Array.isArray(entry) || entry.length !== 2) fail('capability_invalid', 'capabilityProviders entries must be [token, provider] pairs');
    const [token, provider] = entry;
    if (token === null || typeof token !== 'object' || typeof token.id !== 'symbol' || typeof token.name !== 'string') fail('capability_invalid', 'capability provider keys must be capability tokens');
    if (typeof provider !== 'function') fail('capability_invalid', `provider for capability ${token.name} must be a function`);
    if (providers.has(token.id)) fail('capability_invalid', `duplicate provider for capability ${token.name}`);
    providers.set(token.id, provider);
  }
  return providers;
}

function createOperationScope(signal = undefined, capabilityProviders = undefined) {
  const controller = new AbortController();
  let removeAbortListener;
  if (signal !== undefined) {
    if (!(signal instanceof AbortSignal)) fail('operation_invalid', 'signal must be an AbortSignal');
    const abort = () => controller.abort(signal.reason);
    if (signal.aborted) abort();
    else { signal.addEventListener('abort', abort, { once: true }); removeAbortListener = () => signal.removeEventListener('abort', abort); }
  }
  let closed = false;
  const cleanups = [];
  const capabilities = new Map();
  const providers = normalizeCapabilityProviders(capabilityProviders);
  const assertOpen = () => {
    if (closed) fail('operation_closed', 'bundle operation scope is closed');
  };
  const scope = {
    signal: controller.signal,
    acquire(capability) {
      assertOpen();
      if (capability === null || typeof capability !== 'object' || typeof capability.id !== 'symbol' || typeof capability.name !== 'string') fail('capability_invalid', 'acquire requires a capability token');
      const key = capability.id;
      if (capabilities.has(key)) return capabilities.get(key);
      const provider = providers.get(key);
      if (provider === undefined) fail('capability_unbound', `no provider is bound for capability ${capability.name}`);
      const value = provider(scope);
      capabilities.set(key, value);
      return value;
    },
    defer(cleanup) {
      assertOpen();
      if (typeof cleanup !== 'function') fail('cleanup_invalid', 'operation cleanup must be a function');
      cleanups.push(cleanup);
    },
    async close(outcome = 'success', error = undefined) {
      if (closed) return;
      closed = true;
      removeAbortListener?.();
      if (outcome === 'failure' && !controller.signal.aborted) controller.abort(error);
      let cleanupError;
      while (cleanups.length > 0) {
        const cleanup = cleanups.pop();
        try { await cleanup(outcome, error); }
        catch (failure) { cleanupError ??= failure; }
      }
      if (cleanupError !== undefined) throw cleanupError;
    },
  };
  return Object.freeze(scope);
}

function materializedBundle(value, expectedKind, schemaResolver) {
  if (!isRecord(value) || !Object.prototype.hasOwnProperty.call(value, 'kind') || !Object.prototype.hasOwnProperty.call(value, 'facts') || !Object.prototype.hasOwnProperty.call(value, 'slots')) fail('materialization_invalid', 'implementation must return a recursive { kind, facts, slots } materialized pack');
  if (value.kind !== expectedKind) fail('materialization_invalid', `implementation result kind must be ${expectedKind}`);
  const candidate = {
    kind: value.kind,
    facts: value.facts,
    slots: value.slots,
  };
  try {
    return validateBundleDeclaration(candidate, schemaResolver, 'materialized');
  } catch (error) {
    fail('materialization_invalid', `implementation returned an invalid materialized pack: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function logicalBundle(value, expectedKind, schemaResolver) {
  if (!isRecord(value) || value.kind !== expectedKind) fail('decomposition_invalid', `decomposer must return kind ${expectedKind}`);
  try {
    return freezeTree(validateBundleDeclaration(value, schemaResolver, 'logical'));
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
  #operations = new Set();
  #materializedForHandle = new WeakMap();
  #handleForMaterialized = new WeakMap();
  #scopeFactory;
  #capabilityProviders;
  #dataRegistry;
  #physicalByMaterializedHash = new Map();

  constructor({ sessionDirectory = undefined, scopeFactory = undefined, operationScopeFactory = undefined, capabilityProviders = undefined } = {}) {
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
    normalizeCapabilityProviders(capabilityProviders);
    this.#capabilityProviders = capabilityProviders === undefined ? undefined : new Map(capabilityProviders);
    this.#scopeFactory = operationScopeFactory ?? scopeFactory ?? { openOperation: ({ signal, capabilityProviders: providers } = {}) => createOperationScope(signal, providers) };
    if (!isRecord(this.#scopeFactory) || typeof this.#scopeFactory.openOperation !== 'function') fail('operation_invalid', 'scopeFactory must provide openOperation(options)');
    const adapter = (base, pathValue = []) => Object.freeze({
      signal: base.signal,
      path: Object.freeze([...pathValue]),
      acquire: base.acquire.bind(base),
      defer: base.defer.bind(base),
      fork: (nextPath) => adapter(base, nextPath),
      close: (outcome) => base.close(outcome?.status ?? outcome, outcome?.error),
    });
    this.#dataRegistry = new DataPackRegistry({ operationScopeFactory: { openOperation: ({ signal } = {}) => adapter(this.#scopeFactory.openOperation({ signal, capabilityProviders: this.#capabilityProviders })) } });
  }

  register(kind, implementation, contexts = undefined, schema = undefined) {
    if (typeof kind !== 'string' || kind.trim() === '') fail('kind_invalid', 'bundle kind must be a non-empty string');
    if (!isRecord(implementation) || typeof implementation.compose !== 'function') fail('implementation_invalid', `kind ${kind} must supply compose(pack, context)`);
    const contextsAreSchema = isRecord(contexts)
      && ((Object.prototype.hasOwnProperty.call(contexts, 'ports') && Object.prototype.hasOwnProperty.call(contexts, 'unknownPorts'))
        || (Object.prototype.hasOwnProperty.call(contexts, 'logical') && Object.prototype.hasOwnProperty.call(contexts, 'materialized')));
    const contextOptions = contextsAreSchema ? undefined : contexts;
    const registrationSchema = schema
      ?? (contextsAreSchema ? contexts : undefined)
      ?? (isRecord(contextOptions) && Object.prototype.hasOwnProperty.call(contextOptions, 'schema') ? contextOptions.schema : undefined)
      ?? implementation.schema;
    let contract;
    if (registrationSchema !== undefined) {
      try {
        contract = isRecord(registrationSchema) && Object.hasOwn(registrationSchema, 'logical') && Object.hasOwn(registrationSchema, 'materialized')
          ? validateDataPackContract({ kind, ...registrationSchema }, kind)
          : { kind, logical: validateKindSlotSchema(registrationSchema), materialized: validateKindSlotSchema(registrationSchema), slotMode: 'preserve' };
      } catch (error) { fail('schema_invalid', `kind ${kind} has an invalid data-pack contract: ${error instanceof Error ? error.message : String(error)}`); }
    }
    const composeContext = typeof contextOptions === 'function'
      ? contextOptions
      : (isRecord(contextOptions) && typeof contextOptions.compose === 'function' ? contextOptions.compose : (scope) => scope.output);
    const decomposeContext = isRecord(contextOptions) && typeof contextOptions.decompose === 'function' ? contextOptions.decompose : (scope) => scope.input;
    if (typeof composeContext !== 'function' || typeof decomposeContext !== 'function') fail('context_factory_invalid', `kind ${kind} must supply context factories`);
    if (this.#implementations.has(kind)) fail('kind_duplicate', `bundle kind is already registered: ${kind}`);
    const dataContract = contract ?? {
      form: 'bitspark.bundle-kind-contract/1',
      kind,
      logical: { ports: {}, unknownPorts: 'allow' },
      materialized: { ports: {}, unknownPorts: 'allow' },
      slotMode: 'preserve',
    };
    try {
      const registry = this;
      this.#dataRegistry.register(kind, {
        createComposeContext(scope, meta) {
          const root = mkdtempSync(path.join(registry.#stagingDirectory, `${kind.replace(/[^A-Za-z0-9_.-]/g, '_')}-output-`));
          return { scope, meta, root };
        },
        async compose(node, context, meta) {
          const registration = registry.#implementations.get(kind);
          const children = Object.fromEntries(Object.entries(node.slots).map(([slot, packs]) => [slot, packs.map((pack) => registry.#handleForMaterializedPack(pack))]));
          const output = await registration.implementation.compose(
            { kind: node.kind, facts: node.facts, slots: children },
            createBundleContext(createBundleScope(context.root, registry.sessionDirectory, undefined, true, context.scope, (bundle) => registry.#resolveHandle(bundle), meta.path), registration.composeContext, meta),
            meta,
          );
          const outputPack = { ...output, slots: Object.fromEntries(Object.entries(output?.slots ?? {}).map(([slot, packs]) => [slot, packs.map((pack) => pack?.materialized ?? pack)])) };
          registry.#ensureMaterializedKinds(outputPack);
          const materialized = freezeTree(materializedBundle(outputPack, kind, (childKind) => registry.#implementations.get(childKind)?.contract ?? {
            kind: childKind, logical: { ports: {}, unknownPorts: 'allow' }, materialized: { ports: {}, unknownPorts: 'allow' }, slotMode: 'replace',
          }));
          if (registration.contract?.slotMode === 'preserve' && canonicalJson(materialized.slots) !== canonicalJson(node.slots)) fail('materialization_invalid', 'implementation must preserve the recursively materialized child slots', { kind, path: meta.path });
          registry.#physicalByMaterializedHash.set(registry.#dataRegistry.hash(materialized, 'materialized'), context.root);
          return materialized;
        },
        createDecomposeContext(scope, meta) {
          return { scope, meta };
        },
        async decompose(node, context, meta) {
          const registration = registry.#implementations.get(kind);
          if (typeof registration.implementation.decompose !== 'function') fail('implementation_invalid', `kind ${kind} does not supply decompose(pack, context)`);
          const materializedHash = registry.#dataRegistry.hash(node, 'materialized');
          const root = registry.#physicalByMaterializedHash.get(materializedHash) ?? registry.#stagingDirectory;
          const output = await registration.implementation.decompose(node, createBundleContext(createBundleScope(root, registry.sessionDirectory, root === registry.#stagingDirectory ? undefined : { kind, path: root, facts: node.facts, slots: {} }, false, context.scope, undefined, meta.path), registration.decomposeContext, meta), meta);
          return logicalBundle(output, kind, (childKind) => registry.#implementations.get(childKind)?.contract);
        },
      }, dataContract);
    } catch (error) {
      fail(error?.code ?? 'kind_invalid', `kind ${kind} has an invalid data-pack contract: ${error?.message ?? String(error)}`);
    }
    this.#implementations.set(kind, { implementation, composeContext, decomposeContext, contract });
    return this;
  }

  recipeHash(declaration) {
    return this.hash(declaration, 'logical');
  }

  #handleForMaterializedPack(pack) {
    const existing = this.#handleForMaterialized.get(pack);
    if (existing !== undefined) return existing;
    const root = this.#physicalByMaterializedHash.get(this.#dataRegistry.hash(pack, 'materialized'));
    if (root === undefined) fail('context_bundle_invalid', 'child materialization has no filesystem representation');
    const slots = Object.fromEntries(Object.entries(pack.slots).map(([slot, children]) => [slot, children.map((child) => this.#handleForMaterializedPack(child))]));
    const handle = Object.freeze({ kind: pack.kind, path: root, facts: pack.facts, slots, materialized: pack });
    this.#materializedForHandle.set(handle, pack);
    this.#handleForMaterialized.set(pack, handle);
    return handle;
  }

  #rememberHandleTree(handle, pack = handle.materialized ?? this.#toMaterialized(handle)) {
    if (!isRecord(handle) || typeof handle.path !== 'string') return;
    this.#physicalByMaterializedHash.set(this.#dataRegistry.hash(pack, 'materialized'), path.resolve(handle.path));
    for (const [slot, children] of Object.entries(handle.slots ?? {})) {
      children.forEach((child, index) => this.#rememberHandleTree(child, pack.slots?.[slot]?.[index]));
    }
  }

  #ensureMaterializedKinds(pack) {
    for (const children of Object.values(pack?.slots ?? {})) {
      for (const child of children ?? []) {
        if (!this.#implementations.has(child.kind)) {
          try {
            this.#dataRegistry.register(child.kind, { createComposeContext: () => undefined, compose: (node) => node, createDecomposeContext: () => undefined, decompose: (node) => node }, {
              form: 'bitspark.bundle-kind-contract/1', kind: child.kind,
              logical: { ports: {}, unknownPorts: 'allow' }, materialized: { ports: {}, unknownPorts: 'allow' }, slotMode: 'replace',
            });
          } catch (error) { if (error?.code !== 'kind_duplicate') throw error; }
        }
        this.#ensureMaterializedKinds(child);
      }
    }
  }

  #ensureLogicalKinds(pack, active = new WeakSet()) {
    if (!isRecord(pack) || active.has(pack)) return;
    active.add(pack);
    for (const children of Object.values(pack?.slots ?? {})) {
      for (const child of children ?? []) {
        if (!this.#implementations.has(child.kind)) {
          try {
            this.#dataRegistry.register(child.kind, { createComposeContext: () => undefined, compose: (node) => node, createDecomposeContext: () => undefined, decompose: (node) => node }, {
              form: 'bitspark.bundle-kind-contract/1', kind: child.kind,
              logical: { ports: {}, unknownPorts: 'allow' }, materialized: { ports: {}, unknownPorts: 'allow' }, slotMode: 'replace',
            });
          } catch (error) { if (error?.code !== 'kind_duplicate') throw error; }
        }
        this.#ensureLogicalKinds(child, active);
      }
    }
    active.delete(pack);
  }

  canonicalize(declaration, phase = 'logical') {
    if (this.#closed) fail('registry_closed', 'bundle registry is closed');
    try { if (phase === 'logical') this.#ensureLogicalKinds(declaration); return this.#dataRegistry.canonicalize(declaration, phase); }
    catch (error) {
      if (error instanceof BundleRegistryError) throw error;
      fail(error?.code ?? 'schema_invalid', error?.message ?? String(error), error?.details);
    }
  }

  hash(pack, phase = 'logical') {
    try { if (phase === 'logical') this.#ensureLogicalKinds(pack); return this.#dataRegistry.hash(pack, phase); }
    catch (error) {
      if (error instanceof BundleRegistryError) throw error;
      fail(error?.code ?? 'schema_invalid', error?.message ?? String(error), error?.details);
    }
  }

  async compose(declaration, options = {}) {
    if (this.#closed) fail('registry_closed', 'bundle registry is closed');
    const canonical = this.canonicalize(declaration, 'logical');
    const recipeHash = this.#dataRegistry.hash(canonical, 'logical');
    const cached = this.#completed.get(recipeHash);
    if (cached !== undefined) return cached;
    const pending = this.#inFlight.get(recipeHash);
    if (pending !== undefined) return pending;
    const operation = (async () => {
    try {
      const materialized = await this.#dataRegistry.compose(canonical, options);
      return this.#publishTree(canonical, materialized);
    } catch (error) {
      if (error instanceof BundleRegistryError) throw error;
      const cause = error?.details?.cause;
      fail(cause?.code ?? error?.code ?? 'materialization_failed', cause?.message ?? error?.message ?? String(error), error?.details);
    }
    })();
    this.#inFlight.set(recipeHash, operation);
    try { return await operation; }
    finally { if (this.#inFlight.get(recipeHash) === operation) this.#inFlight.delete(recipeHash); }
  }

  async decompose(bundle, options = {}) {
    if (this.#closed) fail('registry_closed', 'bundle registry is closed');
    if (!isRecord(bundle) || typeof bundle.kind !== 'string' || typeof bundle.path !== 'string') fail('bundle_invalid', 'decompose requires a materialized bundle with kind and path');
    const pack = bundle.materialized ?? this.#toMaterialized(bundle);
    this.#rememberHandleTree(bundle, pack);
    try { return await this.#dataRegistry.decompose(pack, options); }
    catch (error) {
      if (error instanceof BundleRegistryError) throw error;
      const cause = error?.details?.cause;
      fail(cause?.code ?? error?.code ?? 'decomposition_failed', cause?.message ?? error?.message ?? String(error), error?.details);
    }
  }

  async decomposePack(pack, options = {}) {
    if (this.#closed) fail('registry_closed', 'bundle registry is closed');
    return this.#dataRegistry.decompose(pack, options);
  }

  #publishTree(declaration, materialized, cache = new Map()) {
    const recipeHash = this.#dataRegistry.hash(declaration, 'logical');
    const completed = this.#completed.get(recipeHash);
    if (completed !== undefined) return completed;
    if (cache.has(recipeHash)) return cache.get(recipeHash);
    const children = {};
    for (const [slot, packs] of Object.entries(materialized.slots)) {
      children[slot] = packs.map((pack, index) => this.#publishTree(declaration.slots[slot]?.[index] ?? pack, pack, cache));
    }
    const source = this.#physicalByMaterializedHash.get(this.#dataRegistry.hash(materialized, 'materialized'));
    if (source === undefined) return materialized;
    const destination = path.join(this.#recipeDirectory, recipeHash.slice('sha256:'.length));
    if (path.resolve(source) !== path.resolve(destination)) {
      if (existsSync(destination)) rmSync(destination, { recursive: true, force: true });
      renameSync(source, destination);
    }
    ensureSafeTree(destination);
    const handle = Object.freeze({ kind: materialized.kind, path: realpathSync(destination), facts: materialized.facts, slots: Object.freeze(children), materialized });
    cache.set(recipeHash, handle);
    this.#completed.set(recipeHash, handle);
    this.#materializedForHandle.set(handle, materialized);
    this.#handleForMaterialized.set(materialized, handle);
    this.#physicalByMaterializedHash.set(this.#dataRegistry.hash(materialized, 'materialized'), handle.path);
    return handle;
  }

  async withOperation(callback, options = {}) {
    if (this.#closed) fail('registry_closed', 'bundle registry is closed');
    if (typeof callback !== 'function') fail('operation_invalid', 'withOperation requires a callback');
    const operationScope = this.#scopeFactory.openOperation({ signal: options.signal, capabilityProviders: options.capabilityProviders ?? this.#capabilityProviders });
    if (!isRecord(operationScope) || typeof operationScope.close !== 'function' || typeof operationScope.acquire !== 'function' || typeof operationScope.defer !== 'function' || !(operationScope.signal instanceof AbortSignal)) fail('operation_invalid', 'scopeFactory.openOperation must return an operation scope');
    this.#operations.add(operationScope);
    const operation = Object.freeze({
      signal: operationScope.signal,
      acquire: (...args) => operationScope.acquire(...args),
      defer: (...args) => operationScope.defer(...args),
      close: (...args) => operationScope.close(...args),
      compose: (declaration) => this.#composeInOperation(declaration, operationScope),
      decompose: (bundle) => this.#decomposeInOperation(bundle, operationScope),
      decomposePack: (pack) => this.#decomposePackInOperation(pack, operationScope),
    });
    try {
      const result = await callback(operation);
      await operationScope.close('success');
      return result;
    } catch (error) {
      let cleanupError;
      try { await operationScope.close('failure', error); }
      catch (failure) { cleanupError = failure; }
      if (cleanupError !== undefined) {
        if (error !== null && typeof error === 'object') {
          error.cleanupError = cleanupError;
          if (error instanceof BundleRegistryError) error.details = { ...(error.details ?? {}), cleanupError };
        } else {
          throw new AggregateError([error, cleanupError], 'bundle operation and cleanup failed');
        }
      }
      throw error;
    } finally {
      this.#operations.delete(operationScope);
    }
  }

  async #composeInOperation(declaration, operation) {
    const canonical = this.canonicalize(declaration);
    return this.#compose(this.#prepare(canonical), [], operation, []);
  }

  async #decomposeInOperation(bundle, operation) {
    if (!isRecord(bundle) || typeof bundle.kind !== 'string' || typeof bundle.path !== 'string') fail('bundle_invalid', 'decompose requires a materialized bundle with kind and path');
    const root = absoluteDirectory(bundle.path);
    if (!isWithin(this.#recipeDirectory, root)) fail('bundle_invalid', 'decompose input must be a completed recipe in this registry session', { path: root });
    const pack = bundle.materialized ?? this.#toMaterialized(bundle);
    return this.#decomposePack(pack, [], operation, [], bundle);
  }

  async #decomposePackInOperation(pack, operation) {
    return this.#decomposePack(pack, [], operation, [], undefined);
  }

  async #decomposePack(pack, ancestors, operation, nodePath, physicalBundle = undefined) {
    throwIfAborted(operation);
    if (ancestors.some((entry) => entry.pack === pack)) fail('bundle_cycle', 'materialized bundle slots contain a cycle', { operation: 'decompose', path: Object.freeze([...nodePath]) });
    if (!isRecord(pack) || typeof pack.kind !== 'string' || !Array.isArray(pack.facts) || !isRecord(pack.slots)) fail('bundle_invalid', 'decompose requires a recursive materialized pack', { operation: 'decompose', path: Object.freeze([...nodePath]) });
    const registration = this.#implementations.get(pack.kind);
    if (registration === undefined) return pack;
    if (typeof registration.implementation.decompose !== 'function') fail('implementation_invalid', `kind ${pack.kind} does not supply decompose(pack, context)`, { operation: 'decompose', path: Object.freeze([...nodePath]), kind: pack.kind });
    let facts;
    try { facts = canonicalizeBundleFacts(pack.facts); }
    catch (error) { fail('bundle_invalid', `materialized bundle facts are invalid: ${error instanceof Error ? error.message : String(error)}`); }
    const slots = {};
    for (const [slot, children] of Object.entries(pack.slots)) {
      if (!Array.isArray(children)) fail('bundle_invalid', `materialized bundle slot ${slot} must be an array`, { operation: 'decompose', path: Object.freeze([...nodePath, slot]) });
      slots[slot] = [];
      const physicalChildren = physicalBundle?.slots?.[slot];
      for (const [index, child] of children.entries()) {
        const physicalChild = Array.isArray(physicalChildren) ? physicalChildren[index] : undefined;
        slots[slot].push(await this.#decomposePack(child, [...ancestors, { pack, slot, index }], operation, [...nodePath, slot, index], physicalChild));
      }
    }
    const logicalPack = Object.freeze({ kind: pack.kind, facts: freezeTree(facts), slots: freezeTree(slots) });
    const root = physicalBundle === undefined ? this.#stagingDirectory : absoluteDirectory(physicalBundle.path);
    const inputBundle = physicalBundle === undefined ? undefined : { ...physicalBundle, path: root, facts };
    try {
      const meta = nodeMetadata('decompose', nodePath, operation.signal);
      const output = await registration.implementation.decompose(
        logicalPack,
        createBundleContext(createBundleScope(root, this.sessionDirectory, inputBundle, false, operation, undefined, nodePath), registration.decomposeContext, meta),
        meta,
      );
      throwIfAborted(operation);
      return logicalBundle(output, pack.kind, (kind) => this.#implementations.get(kind)?.contract);
    } catch (error) {
      if (error instanceof BundleRegistryError) throw error;
      fail('decomposition_failed', `bundle kind ${pack.kind} failed: ${error instanceof Error ? error.message : String(error)}`, { operation: 'decompose', path: Object.freeze([...nodePath]), kind: pack.kind, cause: error });
    }
  }

  #prepare(canonical) {
    const registration = this.#implementations.get(canonical.kind);
    if (registration === undefined) fail('kind_unknown', `no bundle implementation is registered for ${canonical.kind}`, { kind: canonical.kind });
    const slots = {};
    for (const [slot, children] of Object.entries(canonical.slots)) {
      if (!Array.isArray(children)) fail('bundle_invalid', `bundle slot ${slot} must be an array`);
      slots[slot] = children.map((child) => this.#prepare(child));
    }
    return { declaration: canonical, implementation: registration.implementation, composeContext: registration.composeContext, contract: registration.contract, slots, hash: digestBundleDeclaration(canonical, (kind) => this.#implementations.get(kind)?.contract) };
  }

  async #compose(prepared, ancestors, operation, nodePath) {
    throwIfAborted(operation);
    const cycleAt = ancestors.findIndex((entry) => entry.hash === prepared.hash);
    if (cycleAt !== -1) fail('bundle_cycle', `bundle recipe cycle through ${prepared.hash}`, { path: ancestors.slice(cycleAt).map((entry) => entry.slot).filter(Boolean) });
    const completed = this.#completed.get(prepared.hash);
    if (completed !== undefined) return completed;
    const inFlight = this.#inFlight.get(prepared.hash);
    if (inFlight !== undefined) return inFlight;
    const promise = this.#build(prepared, ancestors, operation, nodePath);
    this.#inFlight.set(prepared.hash, promise);
    try { return await promise; }
    finally { if (this.#inFlight.get(prepared.hash) === promise) this.#inFlight.delete(prepared.hash); }
  }

  async #build(prepared, ancestors, operation, nodePath) {
    throwIfAborted(operation);
    // Traverse child slots in canonical slot and array order. A shared operation
    // scope may expose stateful capabilities, so sibling codecs are serialized
    // unless a domain provider deliberately manages its own parallelism.
    const resolved = [];
    for (const [slot, children] of Object.entries(prepared.slots)) {
      const resolvedChildren = [];
      for (const [index, child] of children.entries()) {
        resolvedChildren.push(await this.#compose(child, [...ancestors, { hash: prepared.hash, slot, index }], operation, [...nodePath, slot, index]));
      }
      resolved.push([slot, resolvedChildren]);
    }
    const resolvedSlots = Object.freeze(Object.fromEntries(resolved));
    const slots = Object.freeze(Object.fromEntries(resolved.map(([slot, children]) => [slot, Object.freeze(children.map((child) => this.#toMaterialized(child)))])));
    const outputDirectory = mkdtempSync(path.join(this.#stagingDirectory, `${prepared.hash.slice(7, 19)}-output-`));
    try {
      let output;
      try {
        const meta = nodeMetadata('compose', nodePath, operation.signal);
        output = await prepared.implementation.compose(
          { kind: prepared.declaration.kind, facts: prepared.declaration.facts, slots },
          createBundleContext(createBundleScope(outputDirectory, this.sessionDirectory, undefined, true, operation, (bundle) => this.#resolveHandle(bundle), nodePath), prepared.composeContext, meta),
          meta,
        );
        throwIfAborted(operation);
      } catch (error) {
        if (error instanceof BundleRegistryError) throw error;
        fail('materialization_failed', `bundle kind ${prepared.declaration.kind} failed: ${error instanceof Error ? error.message : String(error)}`, { operation: 'compose', path: Object.freeze([...nodePath]), kind: prepared.declaration.kind, recipeHash: prepared.hash, cause: error });
      }
      const materialized = freezeTree(materializedBundle(output, prepared.declaration.kind, (kind) => this.#implementations.get(kind)?.contract));
      if (prepared.contract?.slotMode !== 'replace' && canonicalJson(materialized.slots) !== canonicalJson(slots)) fail('materialization_invalid', 'implementation must preserve the recursively materialized child slots', { operation: 'compose', path: Object.freeze([...nodePath]) });
      const facts = materialized.facts;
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
      const result = Object.freeze({ kind: prepared.declaration.kind, path: finalPath, facts: freezeTree(facts), slots: resolvedSlots, materialized });
      this.#materializedForHandle.set(result, materialized);
      this.#handleForMaterialized.set(materialized, result);
      this.#completed.set(prepared.hash, result);
      return result;
    } finally {
      rmSync(outputDirectory, { recursive: true, force: true });
    }
  }

  #toMaterialized(bundle) {
    if (bundle.materialized !== undefined) return bundle.materialized;
    const existing = this.#materializedForHandle.get(bundle);
    if (existing !== undefined) return existing;
    const slots = Object.fromEntries(Object.entries(bundle.slots ?? {}).map(([slot, children]) => [slot, Object.freeze(children.map((child) => this.#toMaterialized(child)))]));
    const materialized = Object.freeze({ kind: bundle.kind, facts: bundle.facts, slots: Object.freeze(slots) });
    this.#materializedForHandle.set(bundle, materialized);
    this.#handleForMaterialized.set(materialized, bundle);
    return materialized;
  }

  #resolveHandle(bundle) {
    if (bundle !== null && typeof bundle === 'object') {
      const handle = this.#handleForMaterialized.get(bundle);
      if (handle !== undefined) return handle;
      if (typeof bundle.path === 'string') return bundle;
    }
    return bundle;
  }

  close() {
    if (this.#closed) return;
    if (this.#inFlight.size > 0 || this.#operations.size > 0) fail('registry_busy', 'cannot close a registry with bundle operations in flight');
    this.#closed = true;
    this.#dataRegistry.close();
    if (this.#ownsSession) rmSync(this.sessionDirectory, { recursive: true, force: true });
  }

  dispose() {
    this.close();
  }
}

export function createBundleRegistry(options) {
  return new BundleRegistry(options);
}

