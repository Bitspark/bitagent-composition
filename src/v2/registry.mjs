import { createHash } from 'node:crypto';
import { canonicalJson } from '../data/json.mjs';
import { DataPackError, DataPackRegistry } from '../core/registry.mjs';
import { normalizeBundleSteps } from './steps.mjs';

export const bundleDeclarationV2Form = 'bitspark.bundle-declaration/2';
export const bundleMaterializedV2Form = 'bitspark.bundle-materialized/2';
export const bundleKindRegistrationV2Form = 'bitspark.bundle-kind-registration/2';
export const bundleLockV2Form = 'bitspark.bundle-lock/2';
export const bundleManifestV2Form = 'bitspark.bundle-manifest/2';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = (value) => `sha256:${createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex')}`;
const compareText = (left, right) => left < right ? -1 : left > right ? 1 : 0;
const fail = (code, message, details = undefined) => { throw new DataPackError(code, message, details); };

function text(value, field) {
  if (typeof value !== 'string' || value.trim() === '') fail('schema_invalid', `${field} must be a non-empty string`);
  return value;
}

function manifestPath(value, field) {
  const result = text(value, field);
  if (result.includes('\\') || result.startsWith('/') || /^[A-Za-z]:/u.test(result) || result.split('/').some((part) => part === '' || part === '.' || part === '..')) fail('manifest_invalid', `${field} must be a relative archive path`);
  return result;
}

function normalizePackages(values, files) {
  if (!Array.isArray(values)) fail('manifest_invalid', 'packages must be an array');
  const knownFiles = new Set(files.map((file) => file.path));
  const owned = new Map();
  const normalized = values.map((value, index) => {
    if (!isRecord(value)) fail('manifest_invalid', `packages[${index}] must be an object`);
    const allowed = new Set(['address', 'name', 'version', 'integrity', 'files']);
    if (Object.keys(value).some((key) => !allowed.has(key))) fail('manifest_invalid', `packages[${index}] has unknown fields`);
    const address = text(value.address, `packages[${index}].address`);
    const name = text(value.name, `packages[${index}].name`);
    const version = text(value.version, `packages[${index}].version`);
    const integrity = text(value.integrity, `packages[${index}].integrity`);
    if (!Array.isArray(value.files) || value.files.length === 0) fail('manifest_invalid', `packages[${index}].files must contain at least one path`);
    const packageFiles = [...new Set(value.files.map((file, fileIndex) => manifestPath(file, `packages[${index}].files[${fileIndex}]`)))].sort(compareText);
    if (packageFiles.length !== value.files.length) fail('manifest_invalid', `packages[${index}].files contains duplicate paths`);
    for (const file of packageFiles) {
      if (!knownFiles.has(file)) fail('manifest_invalid', `packages[${index}].files references an unknown file ${file}`);
      const previous = owned.get(file);
      if (previous !== undefined) fail('manifest_invalid', `file ${file} is assigned to packages ${previous} and ${address}`);
      owned.set(file, address);
    }
    return { address, name, version, integrity, files: packageFiles };
  }).sort((left, right) => compareText(left.address, right.address) || compareText(left.name, right.name) || compareText(left.version, right.version) || compareText(left.integrity, right.integrity));
  return Object.freeze(normalized.map((value) => Object.freeze({ ...value, files: Object.freeze(value.files) })));
}

function sha256(value, field) {
  if (typeof value !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(value)) fail('schema_invalid', `${field} must be a sha256 digest`);
  return value;
}

function producerPath(value, field) {
  if (!Array.isArray(value) || value.some((segment) => (typeof segment !== 'string' && !Number.isInteger(segment)) || (typeof segment === 'string' && segment.length === 0) || (typeof segment === 'number' && segment < 0))) fail('manifest_invalid', `${field} must be a non-negative slot path`);
  if (value.length % 2 !== 0) fail('manifest_invalid', `${field} must alternate slot and index`);
  for (let index = 0; index < value.length; index += 2) if (typeof value[index] !== 'string' || !Number.isInteger(value[index + 1])) fail('manifest_invalid', `${field} must alternate slot and index`);
  return Object.freeze([...value]);
}

function normalizeOrigin(value, field, knownKinds, steps) {
  if (!isRecord(value)) fail('manifest_invalid', `${field} must be an origin object`);
  if (typeof value.type !== 'string') fail('manifest_invalid', `${field}.type must be committed or step`);
  if (value.type === 'committed') {
    if (Object.keys(value).some((key) => !['type', 'pick', 'commit', 'blob'].includes(key))) fail('manifest_invalid', `${field} has unknown fields`);
    return Object.freeze({ type: 'committed', pick: text(value.pick, `${field}.pick`), commit: text(value.commit, `${field}.commit`), blob: text(value.blob, `${field}.blob`) });
  }
  if (value.type === 'step') {
    if (Object.keys(value).some((key) => !['type', 'name', 'kind'].includes(key))) fail('manifest_invalid', `${field} has unknown fields`);
    const name = text(value.name, `${field}.name`);
    const kind = text(value.kind, `${field}.kind`);
    if (!knownKinds.has(kind)) fail('kind_unknown', `${field}.kind is not registered: ${kind}`);
    const step = steps.find((candidate) => candidate.name === name);
    if (step === undefined || step.kind !== kind) fail('manifest_invalid', `${field} must name a manifest step with the same kind`);
    return Object.freeze({ type: 'step', name, kind });
  }
  if (value.type === 'handed') {
    if (Object.keys(value).some((key) => !['type', 'name', 'digest', 'commit', 'blob'].includes(key))) fail('manifest_invalid', `${field} has unknown fields`);
    const name = text(value.name, `${field}.name`);
    const handedDigest = sha256(value.digest, `${field}.digest`);
    if ((value.commit === undefined) !== (value.blob === undefined)) fail('manifest_invalid', `${field}.commit and ${field}.blob must be supplied together`);
    return Object.freeze({ type: 'handed', name, digest: handedDigest, ...(value.commit === undefined ? {} : { commit: text(value.commit, `${field}.commit`), blob: text(value.blob, `${field}.blob`) }) });
  }
  fail('manifest_invalid', `${field}.type must be committed, handed, or step`);
}

function stripForm(value, expectedForm, path = 'pack', active = new Set()) {
  if (!isRecord(value)) fail('schema_invalid', `${path} must be an object`);
  if (value.form !== expectedForm) fail('schema_invalid', `${path}.form must be ${expectedForm}`);
  if (Object.keys(value).some((key) => !['form', 'kind', 'facts', 'slots'].includes(key))) fail('schema_invalid', `${path} has unknown fields`);
  if (active.has(value)) fail('bundle_cycle', `cycle in ${path}`);
  active.add(value);
  const kind = text(value.kind, `${path}.kind`);
  if (!Array.isArray(value.facts) || !isRecord(value.slots)) fail('schema_invalid', `${path} must contain facts and slots`);
  const slots = {};
  for (const [name, children] of Object.entries(value.slots)) {
    text(name, `${path}.slots`);
    if (!Array.isArray(children)) fail('schema_invalid', `${path}.slots.${name} must be an array`);
    slots[name] = children.map((child, index) => stripForm(child, expectedForm, `${path}.slots.${name}[${index}]`, active));
  }
  active.delete(value);
  return { kind, facts: value.facts, slots };
}

function addForm(value, form) {
  return { form, kind: value.kind, facts: value.facts, slots: Object.fromEntries(Object.entries(value.slots).map(([name, children]) => [name, children.map((child) => addForm(child, form))])) };
}

function normalizeRegistration(value, field = 'registration') {
  if (!isRecord(value)) fail('registration_invalid', `${field} must be an object`);
  if (Object.keys(value).some((key) => !['form', 'name', 'version', 'digest', 'contract', 'capabilities'].includes(key))) fail('registration_invalid', `${field} has unknown fields`);
  if (value.form !== bundleKindRegistrationV2Form) fail('registration_invalid', `${field}.form must be ${bundleKindRegistrationV2Form}`);
  const name = text(value.name, `${field}.name`);
  const version = text(value.version, `${field}.version`);
  const implementationDigest = sha256(value.digest, `${field}.digest`);
  const contract = isRecord(value.contract) ? {
    name: text(value.contract.name, `${field}.contract.name`),
    version: text(value.contract.version, `${field}.contract.version`),
    ...(value.contract.digest === undefined ? {} : { digest: sha256(value.contract.digest, `${field}.contract.digest`) }),
  } : fail('registration_invalid', `${field}.contract must be an interface identity`);
  const capabilities = Array.isArray(value.capabilities) ? value.capabilities.map((item, index) => {
    if (!isRecord(item)) fail('registration_invalid', `${field}.capabilities[${index}] must be an interface identity`);
    return { name: text(item.name, `${field}.capabilities[${index}].name`), version: text(item.version, `${field}.capabilities[${index}].version`), ...(item.digest === undefined ? {} : { digest: sha256(item.digest, `${field}.capabilities[${index}].digest`) }) };
  }) : fail('registration_invalid', `${field}.capabilities must be an array`);
  return Object.freeze({ form: bundleKindRegistrationV2Form, name, version, digest: implementationDigest, contract: Object.freeze(contract), capabilities: Object.freeze(capabilities) });
}

function registrationWire(value) {
  return { name: value.name, version: value.version, digest: value.digest };
}

/**
 * Check a registered kind digest against a trusted implementation artifact.
 *
 * The v2 wire contract carries `digest` as an implementation identity claim.
 * The generic registry cannot inspect a JavaScript codec or the package that
 * supplied it, so callers that have independently obtained an artifact digest
 * should call this helper (or pass it to register) before accepting the kind.
 */
export function verifyBundleKindImplementationDigest(registration, expectedDigest) {
  const checked = normalizeRegistration(registration);
  const expected = sha256(expectedDigest, 'expectedDigest');
  if (checked.digest !== expected) fail('kind_digest_mismatch', `registered digest for ${checked.name} does not match the trusted implementation digest`, { kind: checked.name, registered: checked.digest, expected });
  return checked;
}

function sortedRegistrations(values) {
  return [...values].sort((left, right) => compareText(left.name, right.name) || compareText(left.version, right.version) || compareText(left.digest, right.digest));
}

function collectKinds(pack, result = new Set()) {
  result.add(pack.kind);
  for (const children of Object.values(pack.slots)) for (const child of children) collectKinds(child, result);
  return result;
}

/** Registry that binds v2 kind identities to the generic recursive traversal engine. */
export class RegisteredDataPackRegistry {
  #registry;
  #registrations = new Map();
  #pendingKinds;
  #closed = false;

  constructor(options = {}) { this.#registry = new DataPackRegistry(options); }

  register(registration, codec, contract, options = undefined) {
    if (typeof registration === 'string') {
      const metadata = this.#pendingKinds?.get(registration);
      if (metadata === undefined) fail('registration_invalid', 'v2 registration must include name, version, digest, contract, and capabilities');
      registration = { form: bundleKindRegistrationV2Form, name: registration, version: metadata.version, digest: metadata.digest, contract: { name: 'bitspark.bundle-kind-contract', version: '1.0.0' }, capabilities: [] };
    }
    let checked = normalizeRegistration(registration);
    if (options !== undefined) {
      if (!isRecord(options)) fail('registration_invalid', 'register options must be an object');
      if (Object.keys(options).some((key) => key !== 'implementationDigest')) fail('registration_invalid', 'register options has unknown fields');
      if (options.implementationDigest !== undefined) checked = verifyBundleKindImplementationDigest(checked, options.implementationDigest);
    }
    if (this.#registrations.has(checked.name)) fail('kind_duplicate', `data-pack kind is already registered: ${checked.name}`);
    if (!isRecord(contract)) fail('contract_invalid', `kind ${checked.name} requires a data-pack contract`);
    this.#registry.register(checked.name, codec, { ...contract, kind: checked.name });
    this.#registrations.set(checked.name, checked);
    return this;
  }

  async registerExtension(extension) {
    if (!isRecord(extension) || typeof extension.register !== 'function' || !Array.isArray(extension.kinds)) fail('registration_invalid', 'extension must provide kinds and register');
    this.#pendingKinds = new Map(extension.kinds.map((kind) => [kind.kind ?? kind.name, kind]));
    try { await extension.register(this); }
    finally { this.#pendingKinds = undefined; }
    return this;
  }

  get registrations() { return Object.freeze(sortedRegistrations(this.#registrations.values())); }

  canonicalize(pack, phase = 'logical') {
    const form = phase === 'logical' ? bundleDeclarationV2Form : bundleMaterializedV2Form;
    const internal = stripForm(pack, form);
    return addForm(this.#registry.canonicalize(internal, phase), form);
  }

  hash(pack, phase = 'logical') {
    const form = phase === 'logical' ? bundleDeclarationV2Form : bundleMaterializedV2Form;
    const internal = stripForm(pack, form);
    const canonical = this.#registry.canonicalize(internal, phase);
    const identities = sortedRegistrations([...collectKinds(canonical)].map((kind) => {
      const registration = this.#registrations.get(kind);
      if (registration === undefined) fail('kind_unknown', `no v2 registration exists for ${kind}`);
      return registration;
    })).map(registrationWire);
    return digest({ form, pack: canonical, kinds: identities });
  }

  recipeHash(pack) { return this.hash(pack, 'logical'); }

  async compose(pack, options = {}) {
    if (this.#closed) fail('registry_closed', 'registry is closed');
    const declaration = stripForm(pack, bundleDeclarationV2Form);
    return addForm(await this.#registry.compose(declaration, options), bundleMaterializedV2Form);
  }

  async decompose(pack, options = {}) {
    if (this.#closed) fail('registry_closed', 'registry is closed');
    const materialized = stripForm(pack, bundleMaterializedV2Form);
    return addForm(await this.#registry.decompose(materialized, options), bundleDeclarationV2Form);
  }

  async withOperation(callback, options = {}) {
    return this.#registry.withOperation(async (operation) => callback(Object.freeze({ ...operation, compose: async (pack) => addForm(await operation.compose(stripForm(pack, bundleDeclarationV2Form)), bundleMaterializedV2Form), decompose: async (pack) => addForm(await operation.decompose(stripForm(pack, bundleMaterializedV2Form)), bundleDeclarationV2Form) })), options);
  }

  createLock(root) {
    const canonical = stripForm(root, bundleDeclarationV2Form);
    const lock = { form: bundleLockV2Form, root: this.hash(root, 'logical'), kinds: sortedRegistrations([...collectKinds(canonical)].map((kind) => {
      const registration = this.#registrations.get(kind);
      if (registration === undefined) fail('kind_unknown', `no v2 registration exists for ${kind}`);
      return registration;
    })).map(registrationWire) };
    return Object.freeze({ ...lock, digest: digest(lock) });
  }

  createManifest({ root, lock, files = [], outputs = undefined, inputs = [], packages = [], entrypoints = [], commands = [], steps = [], requirements = undefined, metadata = undefined } = {}) {
    const rootDigest = typeof root === 'string' ? sha256(root, 'root') : this.hash(root, 'materialized');
    const lockDigest = isRecord(lock) ? digest(Object.fromEntries(Object.entries(lock).filter(([name]) => name !== 'digest'))) : fail('manifest_invalid', 'manifest requires a v2 lock');
    const knownKinds = new Set(this.#registrations.keys());
    const normalizedSteps = normalizeBundleSteps(steps, { knownKinds });
    const normalizeFiles = (entries, field, role) => entries.map((file, index) => {
      if (!isRecord(file)) fail('manifest_invalid', `${field}[${index}] must be an object`);
      const location = `${field}[${index}]`;
      if (file.role !== undefined && file.role !== role) fail('manifest_invalid', `${location}.role must be ${role}`);
      if (!isRecord(file.producer) || file.producer.kind === undefined) fail('manifest_invalid', `${location}.producer must contain kind and path`);
      const producer = { kind: text(file.producer.kind, `${location}.producer.kind`), path: producerPath(file.producer.path, `${location}.producer.path`) };
      if (isRecord(lock) && Array.isArray(lock.kinds) && !lock.kinds.some((kind) => kind?.name === producer.kind)) fail('manifest_invalid', `${location}.producer.kind is not in the lock`);
      const origin = normalizeOrigin(file.origin, `${location}.origin`, knownKinds, normalizedSteps);
      return { path: manifestPath(file.path, `${location}.path`), size: Number.isSafeInteger(file.size) && file.size >= 0 ? file.size : fail('manifest_invalid', `${location}.size must be a non-negative integer`), sha256: sha256(file.sha256, `${location}.sha256`), kind: producer.kind, producer, origin, role, type: file.type === 'symlink' ? 'symlink' : 'file', executable: file.executable === true, ...(file.type === 'symlink' ? { target: manifestPath(file.target, `${location}.target`) } : {}) };
    }).sort((left, right) => compareText(left.path, right.path));
    if (outputs !== undefined && files.length > 0) fail('manifest_invalid', 'provide outputs or files, not both');
    const normalizedFiles = normalizeFiles(outputs ?? files, 'files', 'output');
    const normalizedInputs = normalizeFiles(inputs, 'inputs', 'input');
    for (const [field, entries] of [['files', normalizedFiles], ['inputs', normalizedInputs]]) {
      for (let index = 1; index < entries.length; index += 1) if (entries[index - 1].path === entries[index].path) fail('manifest_invalid', `${field} contains duplicate path ${entries[index].path}`);
    }
    const outputPaths = new Set(normalizedFiles.map((file) => file.path));
    for (const file of normalizedInputs) if (outputPaths.has(file.path)) fail('manifest_invalid', `input/output path collision: ${file.path}`);
    const normalizedPackages = normalizePackages(packages, [...normalizedFiles, ...normalizedInputs]);
    const rootKinds = isRecord(lock) && Array.isArray(lock.kinds) ? [...lock.kinds] : (typeof root === 'string' ? [] : sortedRegistrations([...collectKinds(stripForm(root, bundleMaterializedV2Form))].map((kind) => this.#registrations.get(kind))).map(registrationWire));
    const kindMap = new Map(rootKinds.map((kind) => [kind.name, kind]));
    for (const step of normalizedSteps) {
      const registration = this.#registrations.get(step.kind);
      if (registration === undefined) fail('kind_unknown', `manifest step ${step.name} uses unregistered kind ${step.kind}`);
      kindMap.set(step.kind, registrationWire(registration));
    }
    const kindIdentities = sortedRegistrations([...kindMap.values()]);
    return Object.freeze({ form: bundleManifestV2Form, root: rootDigest, lockDigest, kinds: Object.freeze(kindIdentities), files: Object.freeze(normalizedFiles), ...(normalizedInputs.length ? { inputs: Object.freeze(normalizedInputs) } : {}), ...(normalizedPackages.length ? { packages: normalizedPackages } : {}), ...(entrypoints.length ? { entrypoints: Object.freeze(entrypoints) } : {}), ...(commands.length ? { commands: Object.freeze(commands) } : {}), ...(normalizedSteps.length ? { steps: normalizedSteps } : {}), ...(requirements === undefined ? {} : { requirements }), ...(metadata === undefined ? {} : { metadata }) });
  }

  close() { if (this.#closed) return; this.#closed = true; this.#registry.close(); }
}

export const DataPackV2Error = DataPackError;
