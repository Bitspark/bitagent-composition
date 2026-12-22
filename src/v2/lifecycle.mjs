import { capability, DataPackError } from '../core/registry.mjs';
import { bundleKindRegistrationV2Form, bundleDeclarationV2Form } from './registry.mjs';

export const lifecycleStepForm = 'bitspark.lifecycle-step/2';
export const lifecycleExecutionCapability = capability('bitspark.lifecycle.execution/2');

/** Common repository lifecycle operation names. The SPI accepts any consumer-defined operation string. */
export const lifecycleOperations = Object.freeze({ install: 'install', build: 'build', test: 'test' });

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (code, message, details = undefined) => { throw new DataPackError(code, message, details); };
const text = (value, field) => {
  if (typeof value !== 'string' || value.trim() === '') fail('lifecycle_invalid', `${field} must be a non-empty string`);
  return value;
};
const sha256 = (value, field) => {
  if (typeof value !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(value)) fail('lifecycle_invalid', `${field} must be a sha256 digest`);
  return value;
};
const factTuples = (value, field) => {
  if (!Array.isArray(value)) fail('lifecycle_invalid', `${field} must be an array of [name, value] tuples`);
  const names = new Set();
  return value.map((fact, index) => {
    if (!Array.isArray(fact) || fact.length !== 2 || typeof fact[0] !== 'string' || fact[0].length === 0 || names.has(fact[0])) fail('lifecycle_invalid', `${field}[${index}] must be a unique [name, value] tuple`);
    names.add(fact[0]);
    return [fact[0], fact[1]];
  });
};
const pack = (value, field) => {
  if (!isRecord(value) || typeof value.kind !== 'string' || !Array.isArray(value.facts) || !isRecord(value.slots)) fail('lifecycle_invalid', `${field} must be a recursive data pack`);
  return { kind: value.kind, facts: factTuples(value.facts, `${field}.facts`), slots: value.slots };
};

const operationFact = (facts) => facts.find((fact) => fact[0] === 'operation')?.[1];

/** Build a lifecycle declaration. The operation is data so a consumer can inspect it without loading the codec. */
export function lifecycleDeclaration(kind, operation, facts = [], slots = {}) {
  text(kind, 'kind');
  text(operation, 'operation');
  const normalized = factTuples(facts, 'facts');
  if (normalized.some(([name]) => name === 'operation')) fail('lifecycle_invalid', 'facts must not contain the reserved operation fact');
  if (!isRecord(slots)) fail('lifecycle_invalid', 'slots must be an object');
  return Object.freeze({ form: bundleDeclarationV2Form, kind, facts: Object.freeze([['operation', operation], ...normalized].map((fact) => Object.freeze(fact))), slots: Object.freeze(slots) });
}

/** Contract used by a lifecycle step. Child packs are recursively materialized and preserved. */
export function lifecycleStepContract(kind) {
  text(kind, 'kind');
  return Object.freeze({ form: 'bitspark.bundle-kind-contract/1', kind, materializedSlots: 'preserve', logical: Object.freeze({ ports: Object.freeze({}), unknownPorts: 'allow' }), materialized: Object.freeze({ ports: Object.freeze({}), unknownPorts: 'allow' }) });
}

function resultPack(node, result, phase) {
  if (result === undefined || result === null) return { kind: node.kind, facts: node.facts, slots: node.slots };
  const value = pack(result, `${phase} result`);
  if (value.kind !== node.kind) fail('lifecycle_invalid', `${phase} result changed kind from ${node.kind}`);
  return value;
}

function scopeContext(scope, operation, meta) {
  return Object.freeze({ operation, signal: scope.signal, path: scope.path, acquire: scope.acquire, fork: scope.fork, defer: scope.defer, scope, meta });
}

/**
 * Adapt a consumer-owned lifecycle implementation to the DataPackCodec SPI.
 * If `run` is omitted, the codec acquires lifecycleExecutionCapability and
 * calls its `run` method. This lets a consumer hand a runner in by binding a
 * capability on the registry operation.
 */
export function createLifecycleStepCodec({ operation, run = undefined, decompose = undefined, capabilityToken = lifecycleExecutionCapability } = {}) {
  text(operation, 'operation');
  if (run !== undefined && typeof run !== 'function') fail('lifecycle_invalid', 'run must be a function');
  if (decompose !== undefined && typeof decompose !== 'function') fail('lifecycle_invalid', 'decompose must be a function');
  if (!isRecord(capabilityToken) || typeof capabilityToken.id !== 'symbol') fail('lifecycle_invalid', 'capabilityToken must be a capability token');
  const execute = async ({ node, context, meta, phase }) => {
    const declaredOperation = operationFact(node.facts);
    if (declaredOperation !== undefined && declaredOperation !== operation) fail('lifecycle_operation_mismatch', `declared operation ${String(declaredOperation)} does not match registered operation ${operation}`);
    const implementation = phase === 'compose' ? run : decompose;
    if (implementation !== undefined) return implementation({ node, context, meta, operation, phase });
    const runner = context.acquire(capabilityToken);
    if (!isRecord(runner) || typeof runner.run !== 'function') fail('lifecycle_capability_invalid', `capability ${capabilityToken.name} must provide run`);
    return runner.run({ node, context, meta, operation, phase });
  };
  return Object.freeze({
    createComposeContext(scope, meta) { return scopeContext(scope, operation, meta); },
    async compose(node, context, meta) { return resultPack(node, await execute({ node, context, meta, phase: 'compose' }), 'compose'); },
    createDecomposeContext(scope, meta) { return scopeContext(scope, operation, meta); },
    async decompose(node, context, meta) { return resultPack(node, await execute({ node, context, meta, phase: 'decompose' }), 'decompose'); },
  });
}

/** Registration descriptor for one consumer-owned lifecycle kind. */
export function lifecycleRegistration({ kind, version = '2.0.0', digest, contract = undefined, capabilities = [] } = {}) {
  text(kind, 'kind');
  text(version, 'version');
  sha256(digest, 'digest');
  if (!Array.isArray(capabilities)) fail('lifecycle_invalid', 'capabilities must be an array');
  return Object.freeze({ form: bundleKindRegistrationV2Form, name: kind, version, digest, contract: contract ?? { name: 'bitspark.lifecycle-step', version: '2.0.0' }, capabilities: Object.freeze(capabilities.map((value, index) => {
    if (!isRecord(value)) fail('lifecycle_invalid', `capabilities[${index}] must be an interface identity`);
    return Object.freeze({ ...value });
  })) });
}

/** Register one consumer-owned lifecycle kind. No operation catalogue is closed here. */
export function registerLifecycleStep(registry, { kind, operation, digest, version = '2.0.0', run = undefined, decompose = undefined, capabilityToken = lifecycleExecutionCapability, contract = undefined, capabilities = [] } = {}) {
  if (!isRecord(registry) || typeof registry.register !== 'function') fail('lifecycle_invalid', 'registry must provide register');
  const checkedContract = contract ?? lifecycleStepContract(kind);
  registry.register(lifecycleRegistration({ kind, version, digest, contract: { name: checkedContract.form ?? 'bitspark.bundle-kind-contract', version }, capabilities }), createLifecycleStepCodec({ operation, run, decompose, capabilityToken }), checkedContract);
  return registry;
}

/** Register a set of independently supplied lifecycle kinds. */
export function registerLifecycleSteps(registry, definitions) {
  if (!Array.isArray(definitions)) fail('lifecycle_invalid', 'definitions must be an array');
  for (const definition of definitions) registerLifecycleStep(registry, definition);
  return registry;
}
