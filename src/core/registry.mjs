import { createHash } from 'node:crypto';
import { canonicalJson } from '../data/json.mjs';
import { canonicalizeBundleFacts, digestBundleDeclaration, validateBundleDeclaration, validateDataPackContract } from '../data/pack/model.mjs';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const freezeTree = (value) => {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Array.isArray(value) ? value : Object.values(value)) freezeTree(child);
    Object.freeze(value);
  }
  return value;
};

export class DataPackRegistryError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'DataPackRegistryError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

/** Stable reference name for errors raised by the generic data-pack registry. */
export const DataPackError = DataPackRegistryError;

const fail = (code, message, details = undefined) => { throw new DataPackRegistryError(code, message, details); };
/** Preserve a consumer codec's named refusal. Uncoded failures remain registry failures. */
function throwCodecFailure(error, phase, kind, nodePath) {
  if (error instanceof DataPackRegistryError) throw error;
  if (error !== null && (typeof error === 'object' || typeof error === 'function') && typeof error.code === 'string' && error.code.trim() !== '') throw error;
  fail(phase === 'compose' ? 'materialization_failed' : 'decomposition_failed', `kind ${kind} failed: ${error?.message ?? String(error)}`, { kind, path: nodePath, cause: error });
}
const abortIfNeeded = (scope) => { if (scope.signal.aborted) fail('operation_cancelled', 'data-pack operation was cancelled'); };
const CACHE_POLICIES = new Set(['none', 'operation', 'session', 'persistent']);
const CACHE_RECORD_FORM = 'bitspark.bundle-cache-record/1';
const digestText = (value) => `sha256:${createHash('sha256').update(value, 'utf8').digest('hex')}`;

function hasEntries(value) {
  if (value === undefined || value === null) return false;
  if (typeof value.size === 'number') return value.size > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

/** Create a typed capability whose value is scoped to one operation. */
export function capability(name, create = undefined) {
  if (typeof name !== 'string' || name.trim() === '') fail('capability_invalid', 'capability name must be a non-empty string');
  if (create !== undefined && typeof create !== 'function') fail('capability_invalid', 'capability factory must be a function');
  return Object.freeze(create === undefined ? { id: Symbol(name), name } : { id: Symbol(name), name, create });
}

function normalizeCapabilityBindings(value) {
  if (value === undefined) return new Map();
  if (value === null || typeof value[Symbol.iterator] !== 'function') fail('capability_invalid', 'capabilityBindings must be iterable CapabilityBinding values');
  const bindings = new Map();
  const entries = value instanceof Map ? value.values() : value;
  for (const binding of entries) {
    if (!isRecord(binding) || !isRecord(binding.capability) || typeof binding.capability.id !== 'symbol' || typeof binding.capability.name !== 'string' || typeof binding.acquire !== 'function') fail('capability_invalid', 'capabilityBindings entries must contain capability and acquire');
    if (bindings.has(binding.capability.id)) fail('capability_invalid', `duplicate binding for capability ${binding.capability.name}`);
    bindings.set(binding.capability.id, binding);
  }
  return bindings;
}

function managedScope(signal, path = [], capabilityBindings = new Map()) {
  const controller = new AbortController();
  let removeAbort;
  if (signal !== undefined) {
    if (!(signal instanceof AbortSignal)) fail('operation_invalid', 'signal must be an AbortSignal');
    const relay = () => controller.abort(signal.reason);
    if (signal.aborted) relay();
    else { signal.addEventListener('abort', relay, { once: true }); removeAbort = () => signal.removeEventListener('abort', relay); }
  }
  let closed = false;
  const values = new Map();
  const cleanups = [];
  const assertOpen = () => { if (closed) fail('operation_closed', 'operation scope is closed'); };
  const scope = {
    signal: controller.signal,
    path: Object.freeze([...path]),
    acquire(token) {
      assertOpen();
      if (!isRecord(token) || typeof token.id !== 'symbol' || typeof token.name !== 'string') fail('capability_invalid', 'acquire requires a capability token');
      if (values.has(token.id)) return values.get(token.id);
      const binding = capabilityBindings.get(token.id);
      if (binding === undefined && typeof token.create !== 'function') fail('capability_unbound', `no provider is bound for capability ${token.name}`);
      const value = binding === undefined ? token.create(scope) : binding.acquire(scope);
      values.set(token.id, value);
      return value;
    },
    fork(nextPath) {
      assertOpen();
      if (!Array.isArray(nextPath) || nextPath.some((segment) => (typeof segment !== 'string' && !Number.isInteger(segment)) || (typeof segment === 'string' && segment.length === 0))) fail('scope_path_invalid', 'scope path must be a non-empty string/integer sequence');
      return managedScopeView(scope, Object.freeze([...nextPath]));
    },
    defer(cleanup) { assertOpen(); if (typeof cleanup !== 'function') fail('cleanup_invalid', 'cleanup must be a function'); cleanups.push(cleanup); },
    async close(outcome = { status: 'success' }) {
      if (closed) return;
      closed = true;
      removeAbort?.();
      const failed = outcome?.status === 'failure' || outcome?.status === 'cancelled';
      if (failed && !controller.signal.aborted) controller.abort(outcome?.error);
      let cleanupFailure;
      while (cleanups.length > 0) {
        try { await cleanups.pop()(outcome); } catch (failure) { cleanupFailure ??= failure; }
      }
      if (cleanupFailure !== undefined) throw cleanupFailure;
    },
  };
  return Object.freeze(scope);
}

function managedScopeView(parent, path) {
  return Object.freeze({
    signal: parent.signal,
    path,
    acquire: parent.acquire,
    fork: (nextPath) => parent.fork(nextPath),
    defer: parent.defer,
    close: parent.close,
  });
}

function equalSlots(left, right) { return canonicalJson(left) === canonicalJson(right); }

export class DataPackRegistry {
  #registrations = new Map();
  #closed = false;
  #defaultSignal;
  #scopeFactory;
  #capabilityBindings;
  #cachePolicy;
  #environmentFingerprint;
  #codecVersion;
  #providerIdentity;
  #executionPolicy;
  #capabilityFingerprint;
  #cacheStore;
  #sessionCompose = new Map();
  #sessionDecompose = new Map();

  constructor({ signal = undefined, scopeFactory = undefined, operationScopeFactory = undefined, capabilityBindings = undefined, cachePolicy = 'operation', environmentFingerprint = 'default', codecVersion = '1', providerIdentity = 'generic', executionPolicy = 'default', capabilityFingerprint = undefined, cacheStore = undefined } = {}) {
    this.#defaultSignal = signal;
    this.#capabilityBindings = normalizeCapabilityBindings(capabilityBindings);
    this.#scopeFactory = operationScopeFactory ?? scopeFactory ?? { openOperation: (options = {}) => managedScope(options.signal ?? this.#defaultSignal, [], normalizeCapabilityBindings(options.capabilityBindings ?? this.#capabilityBindings)) };
    if (!isRecord(this.#scopeFactory) || typeof this.#scopeFactory.openOperation !== 'function') fail('operation_invalid', 'scopeFactory must provide openOperation(options)');
    if (!CACHE_POLICIES.has(cachePolicy)) fail('cache_policy_invalid', `unknown cache policy ${cachePolicy}`);
    if (cachePolicy === 'persistent' && (!isRecord(cacheStore) || typeof cacheStore.get !== 'function' || typeof cacheStore.set !== 'function')) fail('cache_store_invalid', 'persistent cache policy requires a cacheStore with get and set methods');
    if (typeof environmentFingerprint !== 'string' || environmentFingerprint.length === 0) fail('environment_invalid', 'environmentFingerprint must be a non-empty string');
    if (typeof codecVersion !== 'string' || codecVersion.length === 0) fail('codec_version_invalid', 'codecVersion must be a non-empty string');
    if (typeof providerIdentity !== 'string' || providerIdentity.length === 0) fail('provider_identity_invalid', 'providerIdentity must be a non-empty string');
    if (typeof executionPolicy !== 'string' || executionPolicy.length === 0) fail('execution_policy_invalid', 'executionPolicy must be a non-empty string');
    if (capabilityFingerprint !== undefined && (typeof capabilityFingerprint !== 'string' || capabilityFingerprint.length === 0)) fail('capability_fingerprint_invalid', 'capabilityFingerprint must be a non-empty string');
    this.#cachePolicy = cachePolicy;
    this.#environmentFingerprint = environmentFingerprint;
    this.#codecVersion = codecVersion;
    this.#providerIdentity = providerIdentity;
    this.#executionPolicy = executionPolicy;
    this.#capabilityFingerprint = capabilityFingerprint;
    this.#cacheStore = cacheStore;
  }

  register(kind, codec, contract) {
    if (typeof kind !== 'string' || kind.trim() === '') fail('kind_invalid', 'data-pack kind must be a non-empty string');
    if (!isRecord(codec) || typeof codec.createComposeContext !== 'function' || typeof codec.compose !== 'function' || typeof codec.createDecomposeContext !== 'function' || typeof codec.decompose !== 'function') fail('codec_invalid', `kind ${kind} must supply createComposeContext, compose, createDecomposeContext, and decompose`);
    let checked;
    try { checked = validateDataPackContract({ ...contract, kind }, kind); } catch (error) { fail('contract_invalid', `kind ${kind} has an invalid contract: ${error.message}`); }
    if (this.#registrations.has(kind)) fail('kind_duplicate', `data-pack kind is already registered: ${kind}`);
    this.#registrations.set(kind, { codec, contract: checked });
    return this;
  }

  #resolver = (kind) => this.#registrations.get(kind)?.contract;

  #ensureKnown(pack, phase, path = []) {
    if (this.#registrations.get(pack.kind) === undefined) fail('kind_unknown', `no codec is registered for ${pack.kind}`, { kind: pack.kind, path, phase });
    for (const [slot, children] of Object.entries(pack.slots)) {
      children.forEach((child, index) => this.#ensureKnown(child, phase, [...path, slot, index]));
    }
    return pack;
  }

  #assertRegisteredKinds(value, phase, path = [], active = new WeakSet()) {
    if (!isRecord(value)) return;
    if (active.has(value)) return;
    active.add(value);
    if (typeof value.kind === 'string' && this.#registrations.get(value.kind) === undefined) {
      fail('kind_unknown', `no codec is registered for ${value.kind}`, { kind: value.kind, path, phase });
    }
    if (isRecord(value.slots)) {
      for (const [slot, children] of Object.entries(value.slots)) {
        if (Array.isArray(children)) children.forEach((child, index) => this.#assertRegisteredKinds(child, phase, [...path, slot, index], active));
      }
    }
    active.delete(value);
  }

  canonicalize(pack, phase) {
    if (this.#closed) fail('registry_closed', 'registry is closed');
    if (phase !== 'logical' && phase !== 'materialized') fail('phase_invalid', 'phase must be logical or materialized');
    this.#assertRegisteredKinds(pack, phase);
    let checked;
    try { checked = validateBundleDeclaration(pack, this.#resolver, phase); }
    catch (error) {
      if (error instanceof DataPackRegistryError) throw error;
      fail(error?.code ?? 'pack_invalid', error?.message ?? String(error), { phase, cause: error });
    }
    return freezeTree(this.#ensureKnown(checked, phase));
  }

  hash(pack, phase) {
    if (phase !== 'logical' && phase !== 'materialized') fail('phase_invalid', 'phase must be logical or materialized');
    return digestBundleDeclaration(this.canonicalize(pack, phase), this.#resolver, phase);
  }

  async compose(pack, options = {}) {
    if (this.#closed) fail('registry_closed', 'registry is closed');
    return this.withOperation((operation) => operation.compose(pack), options);
  }

  async decompose(pack, options = {}) {
    if (this.#closed) fail('registry_closed', 'registry is closed');
    return this.withOperation((operation) => operation.decompose(pack), options);
  }

  async withOperation(callback, options = {}) {
    if (this.#closed) fail('registry_closed', 'registry is closed');
    if (typeof callback !== 'function') fail('operation_invalid', 'withOperation requires a callback');
    const environmentFingerprint = options.environmentFingerprint ?? this.#environmentFingerprint;
    if (typeof environmentFingerprint !== 'string' || environmentFingerprint.length === 0) fail('environment_invalid', 'environmentFingerprint must be a non-empty string');
    const selectedBindings = options.capabilityBindings ?? this.#capabilityBindings;
    const normalizedBindings = normalizeCapabilityBindings(selectedBindings);
    const capabilityFingerprint = options.capabilityFingerprint ?? this.#capabilityFingerprint;
    if (capabilityFingerprint !== undefined && (typeof capabilityFingerprint !== 'string' || capabilityFingerprint.length === 0)) fail('capability_fingerprint_invalid', 'capabilityFingerprint must be a non-empty string');
    const allowSharedCache = (!hasEntries(normalizedBindings) && !hasEntries(options.capabilityProviders)) || capabilityFingerprint !== undefined;
    const scope = this.#scopeFactory.openOperation({ signal: options.signal ?? this.#defaultSignal, capabilityBindings: selectedBindings, capabilityProviders: options.capabilityProviders });
    if (!isRecord(scope) || !(scope.signal instanceof AbortSignal) || !Array.isArray(scope.path) || typeof scope.acquire !== 'function' || typeof scope.fork !== 'function' || typeof scope.defer !== 'function' || typeof scope.close !== 'function') fail('operation_invalid', 'scopeFactory.openOperation must return a managed operation scope');
    const completed = new Map();
    const inFlight = new Map();
    const decomposeCompleted = new Map();
    const decomposeInFlight = new Map();
    const operation = Object.freeze({
      signal: scope.signal,
      path: scope.path,
      acquire: scope.acquire,
      fork: scope.fork,
      defer: scope.defer,
      close: scope.close,
      compose: (value) => this.composeInScope(value, scope, completed, inFlight, environmentFingerprint, capabilityFingerprint, allowSharedCache),
      decompose: (value) => this.decomposeInScope(value, scope, decomposeCompleted, decomposeInFlight, environmentFingerprint, capabilityFingerprint, allowSharedCache),
    });
    try {
      const result = await callback(operation);
      await scope.close({ status: 'success' });
      return result;
    } catch (error) {
      try { await scope.close({ status: scope.signal.aborted ? 'cancelled' : 'failure', error }); } catch (cleanupError) { if (error && typeof error === 'object') error.cleanupError = cleanupError; }
      throw error;
    }
  }

  #cacheKey(inputHash, phase, environmentFingerprint = this.#environmentFingerprint, capabilityFingerprint = this.#capabilityFingerprint) {
    return digestText(canonicalJson({ phase, inputHash, environmentFingerprint, codecVersion: this.#codecVersion, providerIdentity: this.#providerIdentity, executionPolicy: this.#executionPolicy, capabilityFingerprint: capabilityFingerprint ?? 'none' }));
  }

  async #getCached(key, operationCache, phase, inputHash, allowSharedCache) {
    if (this.#cachePolicy === 'none') return undefined;
    const local = operationCache.get(key);
    if (local !== undefined) return local;
    if (!allowSharedCache) return undefined;
    const session = (phase === 'compose' ? this.#sessionCompose : this.#sessionDecompose).get(key);
    if (session !== undefined) { operationCache.set(key, session); return session; }
    if (this.#cachePolicy === 'persistent') {
      const value = await this.#cacheStore.get(key);
      if (!isRecord(value) || value.form !== CACHE_RECORD_FORM || value.phase !== phase || value.inputHash !== inputHash || typeof value.outputHash !== 'string' || !isRecord(value.value)) return undefined;
      try {
        const outputPhase = phase === 'compose' ? 'materialized' : 'logical';
        const checked = this.canonicalize(value.value, outputPhase);
        if (this.hash(checked, outputPhase) !== value.outputHash) return undefined;
        operationCache.set(key, checked);
        return checked;
      } catch {
        return undefined;
      }
    }
    return undefined;
  }

  async #setCached(key, value, operationCache, phase, inputHash, allowSharedCache) {
    if (this.#cachePolicy === 'none') return;
    operationCache.set(key, value);
    if (!allowSharedCache) return;
    if (this.#cachePolicy === 'session' || this.#cachePolicy === 'persistent') (phase === 'compose' ? this.#sessionCompose : this.#sessionDecompose).set(key, value);
    if (this.#cachePolicy === 'persistent') {
      const outputPhase = phase === 'compose' ? 'materialized' : 'logical';
      await this.#cacheStore.set(key, { form: CACHE_RECORD_FORM, phase, inputHash, outputHash: this.hash(value, outputPhase), value });
    }
  }

  async composeInScope(value, scope, completed = new Map(), inFlight = new Map(), environmentFingerprint = this.#environmentFingerprint, capabilityFingerprint = this.#capabilityFingerprint, allowSharedCache = true) {
    return this.#composeInScope(value, scope, [], [], completed, inFlight, environmentFingerprint, capabilityFingerprint, allowSharedCache);
  }

  async decomposeInScope(value, scope, completed = new Map(), inFlight = new Map(), environmentFingerprint = this.#environmentFingerprint, capabilityFingerprint = this.#capabilityFingerprint, allowSharedCache = true) {
    return this.#decomposeInScope(value, scope, [], [], completed, inFlight, environmentFingerprint, capabilityFingerprint, allowSharedCache);
  }

  async #composeInScope(value, scope, nodePath, ancestors, completed, inFlight, environmentFingerprint, capabilityFingerprint, allowSharedCache) {
    abortIfNeeded(scope);
    const declaration = this.canonicalize(value, 'logical');
    const hash = this.hash(declaration, 'logical');
    if (ancestors.includes(hash)) fail('bundle_cycle', 'data-pack recipe cycle detected', { path: nodePath });
    const key = this.#cacheKey(hash, 'compose', environmentFingerprint, capabilityFingerprint);
    const cached = await this.#getCached(key, completed, 'compose', hash, allowSharedCache);
    if (cached !== undefined) return cached;
    const pending = inFlight.get(key);
    if (pending !== undefined) return pending;
    const registration = this.#registrations.get(declaration.kind);
    if (registration === undefined) fail('kind_unknown', `no codec is registered for ${declaration.kind}`, { kind: declaration.kind, path: nodePath });
    const promise = (async () => {
      const childSlots = {};
      for (const [slot, children] of Object.entries(declaration.slots)) {
        childSlots[slot] = [];
        for (const [index, child] of children.entries()) childSlots[slot].push(await this.#composeInScope(child, scope, [...nodePath, slot, index], [...ancestors, hash], completed, inFlight, environmentFingerprint, capabilityFingerprint, allowSharedCache));
      }
      const metadata = Object.freeze({ operation: 'compose', path: Object.freeze([...nodePath]), signal: scope.signal });
      const contextScope = scope.fork(nodePath);
      let context;
      let output;
      try { context = await registration.codec.createComposeContext(contextScope, metadata); output = await registration.codec.compose({ kind: declaration.kind, facts: declaration.facts, slots: childSlots }, context, metadata); }
      catch (error) { throwCodecFailure(error, 'compose', declaration.kind, nodePath); }
      abortIfNeeded(scope);
      if (!isRecord(output) || output.kind !== declaration.kind) fail('materialization_invalid', `codec changed kind from ${declaration.kind}`, { kind: declaration.kind, path: nodePath });
      const materialized = freezeTree(this.canonicalize(output, 'materialized'));
      if (registration.contract.materializedSlots === 'preserve' && !equalSlots(materialized.slots, childSlots)) fail('materialization_invalid', 'codec must preserve recursively materialized child slots', { kind: declaration.kind, path: nodePath });
      await this.#setCached(key, materialized, completed, 'compose', hash, allowSharedCache);
      return materialized;
    })();
    inFlight.set(key, promise);
    try { return await promise; } finally { if (inFlight.get(key) === promise) inFlight.delete(key); }
  }

  async #decomposeInScope(value, scope, nodePath, ancestors, completed, inFlight, environmentFingerprint, capabilityFingerprint, allowSharedCache) {
    abortIfNeeded(scope);
    const materialized = this.canonicalize(value, 'materialized');
    const materializedHash = this.hash(materialized, 'materialized');
    if (ancestors.includes(materializedHash)) fail('bundle_cycle', 'materialized data-pack cycle detected', { path: nodePath });
    const key = this.#cacheKey(materializedHash, 'decompose', environmentFingerprint, capabilityFingerprint);
    const cached = await this.#getCached(key, completed, 'decompose', materializedHash, allowSharedCache);
    if (cached !== undefined) return cached;
    const pending = inFlight.get(key);
    if (pending !== undefined) return pending;
    const registration = this.#registrations.get(materialized.kind);
    if (registration === undefined) fail('kind_unknown', `no codec is registered for ${materialized.kind}`, { kind: materialized.kind, path: nodePath });
    const promise = (async () => {
      const childSlots = {};
      for (const [slot, children] of Object.entries(materialized.slots)) {
        childSlots[slot] = [];
        for (const [index, child] of children.entries()) childSlots[slot].push(await this.#decomposeInScope(child, scope, [...nodePath, slot, index], [...ancestors, materializedHash], completed, inFlight, environmentFingerprint, capabilityFingerprint, allowSharedCache));
      }
      const metadata = Object.freeze({ operation: 'decompose', path: Object.freeze([...nodePath]), signal: scope.signal });
      const contextScope = scope.fork(nodePath);
      let context;
      let output;
      try { context = await registration.codec.createDecomposeContext(contextScope, metadata); output = await registration.codec.decompose({ kind: materialized.kind, facts: canonicalizeBundleFacts(materialized.facts), slots: childSlots }, context, metadata); }
      catch (error) { throwCodecFailure(error, 'decompose', materialized.kind, nodePath); }
      abortIfNeeded(scope);
      if (!isRecord(output) || output.kind !== materialized.kind) fail('decomposition_invalid', `codec changed kind from ${materialized.kind}`, { kind: materialized.kind, path: nodePath });
      const logical = freezeTree(this.canonicalize(output, 'logical'));
      await this.#setCached(key, logical, completed, 'decompose', materializedHash, allowSharedCache);
      return logical;
    })();
    inFlight.set(key, promise);
    try { return await promise; }
    finally { if (inFlight.get(key) === promise) inFlight.delete(key); }
  }

  close() { this.#closed = true; }
}
