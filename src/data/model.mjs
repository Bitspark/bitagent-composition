import { createHash } from 'node:crypto';

export const lockForm = 'bitagent.composition.lock/1';
export const bundleRequestForm = 'bitagent.composition.bundle-request/1';
export const bundleManifestForm = 'bitagent.composition.bundle/1';
export const bundleResultForm = 'bitagent.composition.bundle-result/1';
export const auditReportForm = 'bitagent.composition.audit-report/1';
export const sourcesForm = 'bitagent.composition.sources/1';
export const verifiedBundleForm = 'bitagent.composition.verified-bundle/1';
export const repositoryRoleForm = 'bitspark.repository-role/v1';
export const repositoryTargetsForm = 'bitspark.repository-targets/v1';
export const machineFactsForm = 'bitspark.machine-facts/v1';
export const machineFactValuesForm = 'bitspark.machine-fact-values/v1';
export const FORMS = Object.freeze({ lockForm, bundleRequestForm, bundleManifestForm, bundleResultForm, auditReportForm, sourcesForm, verifiedBundleForm, repositoryRoleForm, repositoryTargetsForm, machineFactsForm, machineFactValuesForm });

const SHA1 = /^[0-9a-f]{40}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const KINDS = new Set(['interface', 'implementation', 'harness', 'declaration', 'runner', 'runtime', 'tool', 'data', 'artifact']);
const OUTPUT_KINDS = new Set(['runtime', 'source', 'metadata', 'evidence']);
const MODES = new Set(['runtime', 'source', 'runtime-and-source']);
const RESULT_STATUSES = new Set(['succeeded', 'failed']);
const AUDIT_STATUSES = new Set(['passed', 'failed', 'inconclusive']);
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export class CompositionValidationError extends TypeError {
  constructor(code, message, path) {
    super(path ? `${path}: ${message}` : message);
    this.name = 'CompositionValidationError';
    this.code = code;
    if (path) this.path = path;
  }
}

const fail = (code, message, path) => { throw new CompositionValidationError(code, message, path); };
const record = (value, path) => { if (!isRecord(value)) fail('schema_invalid', 'must be an object', path); return value; };
const array = (value, path) => { if (!Array.isArray(value)) fail('schema_invalid', 'must be an array', path); return value; };
const text = (value, path) => { if (typeof value !== 'string' || value.trim() === '') fail('schema_invalid', 'must be a non-empty string', path); return value; };
const integer = (value, path, min = 0) => { if (!Number.isInteger(value) || value < min) fail('schema_invalid', `must be an integer >= ${min}`, path); return value; };
const unknown = (value, allowed, path) => { for (const key of Object.keys(value)) if (!allowed.has(key)) fail('unknown_field', `unknown field ${key}`, `${path}.${key}`); };
const digest = (value, path) => { if (typeof value !== 'string' || !DIGEST.test(value)) fail('digest_invalid', 'must be a sha256: digest', path); return value; };
const sha1 = (value, path) => { if (typeof value !== 'string' || !SHA1.test(value)) fail('source_invalid', 'must be a full 40-character lowercase commit', path); return value; };
const safePath = (value, path) => {
  text(value, path);
  if (value.includes('\0') || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('/') || value.startsWith('\\') || value.split(/[\\/]+/).includes('..')) fail('unsafe_output_path', 'must be a relative path without traversal', path);
  return value;
};
const symlinkTarget = (value, path) => {
  text(value, path);
  if (value.length === 0 || value.includes('\0') || value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) fail('unsafe_output_path', 'must be a non-empty relative POSIX path', path);
  return value;
};
const dateTime = (value, path) => { text(value, path); if (Number.isNaN(Date.parse(value))) fail('schema_invalid', 'must be an ISO date-time', path); return value; };
const uniqueStrings = (values, path) => {
  const seen = new Set();
  values.forEach((value, index) => { text(value, `${path}[${index}]`); if (seen.has(value)) fail('duplicate_entry', `duplicate value ${value}`, `${path}[${index}]`); seen.add(value); });
};

// Canonical ordering uses Unicode UTF-16 code-unit order. Set-like arrays are
// normalized before hashing, while ordered arrays such as picks retain order.
const compareCodeUnits = (left, right) => {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = left.charCodeAt(index) - right.charCodeAt(index);
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
};
const sortSet = (values) => [...values].sort((left, right) => compareCodeUnits(canonicalJson(left), canonicalJson(right)));

// JSON.parse discards duplicate keys. This scanner rejects them before parsing.
function scanJson(source, name) {
  let index = 0;
  const whitespace = () => { while (index < source.length && /\s/.test(source[index])) index += 1; };
  const scanString = () => {
    const start = index++;
    while (index < source.length) {
      const character = source[index++];
      if (character === '\\') { if (index >= source.length) fail('json_invalid', 'unterminated escape', name); index += source[index] === 'u' ? 5 : 1; }
      else if (character === '"') { try { return JSON.parse(source.slice(start, index)); } catch { fail('json_invalid', 'invalid string escape', name); } }
      else if (character < ' ') fail('json_invalid', 'control character in string', name);
    }
    fail('json_invalid', 'unterminated string', name);
  };
  const scanValue = () => {
    whitespace();
    const character = source[index];
    if (character === '"') { scanString(); return; }
    if (character === '{') { scanObject(); return; }
    if (character === '[') { scanArray(); return; }
    if (source.startsWith('true', index)) { index += 4; return; }
    if (source.startsWith('false', index)) { index += 5; return; }
    if (source.startsWith('null', index)) { index += 4; return; }
    const match = source.slice(index).match(/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/);
    if (!match) fail('json_invalid', 'invalid JSON value', name);
    index += match[0].length;
  };
  const scanObject = () => {
    index += 1; whitespace(); const keys = new Set();
    if (source[index] === '}') { index += 1; return; }
    while (index < source.length) {
      whitespace(); if (source[index] !== '"') fail('json_invalid', 'object key must be a string', name);
      const key = scanString(); if (keys.has(key)) fail('duplicate_key', `duplicate object key ${key}`, name); keys.add(key);
      whitespace(); if (source[index++] !== ':') fail('json_invalid', 'expected colon after object key', name); scanValue(); whitespace();
      if (source[index] === '}') { index += 1; return; }
      if (source[index++] !== ',') fail('json_invalid', 'expected comma in object', name);
    }
    fail('json_invalid', 'unterminated object', name);
  };
  const scanArray = () => {
    index += 1; whitespace(); if (source[index] === ']') { index += 1; return; }
    while (index < source.length) { scanValue(); whitespace(); if (source[index] === ']') { index += 1; return; } if (source[index++] !== ',') fail('json_invalid', 'expected comma in array', name); }
    fail('json_invalid', 'unterminated array', name);
  };
  scanValue(); whitespace(); if (index !== source.length) fail('json_invalid', 'unexpected trailing JSON', name);
}

export function parseJson(source, name = 'JSON') {
  if (typeof source !== 'string') fail('json_invalid', 'must be text', name);
  scanJson(source, name);
  try { return JSON.parse(source); } catch (error) { fail('json_invalid', error.message, name); }
}

export function canonicalJson(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') { if (!Number.isFinite(value)) fail('schema_invalid', 'canonical values require finite numbers'); return JSON.stringify(value); }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort(compareCodeUnits);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  fail('schema_invalid', `canonical values cannot contain ${typeof value}`);
}

function validateBundleFactValue(value, path, active = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') { if (!Number.isFinite(value)) fail('schema_invalid', 'must be a finite number', path); return value; }
  if (Array.isArray(value)) {
    if (active.has(value)) fail('schema_invalid', 'must not contain a cycle', path);
    active.add(value); const result = value.map((item, index) => validateBundleFactValue(item, `${path}[${index}]`, active)); active.delete(value); return result;
  }
  if (isRecord(value)) {
    if (active.has(value)) fail('schema_invalid', 'must not contain a cycle', path);
    active.add(value); const result = {};
    for (const [key, item] of Object.entries(value)) { if (item === undefined) fail('schema_invalid', 'must not contain undefined', `${path}.${key}`); result[key] = validateBundleFactValue(item, `${path}.${key}`, active); }
    active.delete(value); return result;
  }
  fail('schema_invalid', 'must contain JSON values', path);
}

function canonicalizeBundleFactsInternal(value, path) {
  const facts = array(value, path);
  const factNames = new Set();
  return facts.map((factValue, index) => {
    const fact = array(factValue, `${path}[${index}]`);
    if (fact.length !== 2) fail('schema_invalid', 'fact must be a [name, value] tuple', `${path}[${index}]`);
    const name = text(fact[0], `${path}[${index}][0]`);
    if (factNames.has(name)) fail('duplicate_entry', `duplicate fact ${name}`, `${path}[${index}][0]`);
    factNames.add(name);
    const item = validateBundleFactValue(fact[1], `${path}[${index}][1]`);
    return Object.freeze([name, item]);
  }).sort((left, right) => compareCodeUnits(left[0], right[0]));
}

export function canonicalizeBundleFacts(value) {
  return canonicalizeBundleFactsInternal(value, 'bundleFacts');
}

const SLOT_ORDERS = new Set(['ordered', 'set', 'multiset']);
const IDENTITY_KINDS = new Set(['fact', 'digest']);
const IDENTITY_NORMALIZERS = new Set(['none', 'path', 'string', 'package', 'digest', 'lowercase']);

function validateSlotRule(value, path) {
  const rule = record(value, path);
  unknown(rule, new Set(['min', 'max', 'ordering', 'identity', 'expectedKinds']), path);
  integer(rule.min, `${path}.min`);
  if (rule.max !== 'many') integer(rule.max, `${path}.max`);
  if (rule.max !== 'many' && rule.max < rule.min) fail('schema_invalid', 'max must be at least min', path);
  if (!SLOT_ORDERS.has(rule.ordering)) fail('schema_invalid', 'ordering must be ordered, set, or multiset', `${path}.ordering`);
  if (hasOwn(rule, 'identity')) {
    const identity = record(rule.identity, `${path}.identity`);
    unknown(identity, new Set(['kind', 'name', 'normalize']), `${path}.identity`);
    if (!IDENTITY_KINDS.has(identity.kind)) fail('schema_invalid', 'identity kind must be fact or digest', `${path}.identity.kind`);
    if (identity.kind === 'fact') {
      text(identity.name, `${path}.identity.name`);
      if (hasOwn(identity, 'normalize') && !IDENTITY_NORMALIZERS.has(identity.normalize)) fail('schema_invalid', 'unknown identity normalizer', `${path}.identity.normalize`);
    } else if (hasOwn(identity, 'name') || hasOwn(identity, 'normalize')) {
      fail('schema_invalid', 'digest identity cannot declare name or normalize', `${path}.identity`);
    }
  }
  if (rule.ordering === 'set' && !hasOwn(rule, 'identity')) fail('schema_invalid', 'set ports require an identity rule', path);
  let expectedKinds;
  if (hasOwn(rule, 'expectedKinds')) {
    expectedKinds = array(rule.expectedKinds, `${path}.expectedKinds`).map((kind, index) => text(kind, `${path}.expectedKinds[${index}]`));
    uniqueStrings(expectedKinds, `${path}.expectedKinds`);
  }
  return {
    min: rule.min,
    max: rule.max,
    ordering: rule.ordering,
    ...(hasOwn(rule, 'identity') ? { identity: { ...rule.identity } } : {}),
    ...(expectedKinds === undefined ? {} : { expectedKinds }),
  };
}

export function validateKindSlotSchema(value, prefix = 'kindSlotSchema') {
  const schema = record(value, prefix);
  unknown(schema, new Set(['ports', 'unknownPorts', 'unknownPortRule', 'slotNameNormalization']), prefix);
  const ports = record(schema.ports, `${prefix}.ports`);
  if (schema.unknownPorts !== 'reject' && schema.unknownPorts !== 'allow') fail('schema_invalid', 'unknownPorts must be reject or allow', `${prefix}.unknownPorts`);
  const normalizedPorts = {};
  for (const [name, rule] of Object.entries(ports).sort(([left], [right]) => compareCodeUnits(left, right))) {
    text(name, `${prefix}.ports.${name}`);
    normalizedPorts[name] = validateSlotRule(rule, `${prefix}.ports.${name}`);
  }
  const result = { ports: normalizedPorts, unknownPorts: schema.unknownPorts };
  if (hasOwn(schema, 'unknownPortRule')) result.unknownPortRule = validateSlotRule(schema.unknownPortRule, `${prefix}.unknownPortRule`);
  if (hasOwn(schema, 'slotNameNormalization')) {
    if (!IDENTITY_NORMALIZERS.has(schema.slotNameNormalization)) fail('schema_invalid', 'unknown slot name normalizer', `${prefix}.slotNameNormalization`);
    result.slotNameNormalization = schema.slotNameNormalization;
  }
  return result;
}

export function validateDataPackContract(value, expectedKind = undefined) {
  const contract = record(value, 'dataPackContract');
  unknown(contract, new Set(['form', 'kind', 'logical', 'materialized', 'slotMode', 'materializedSlots']), 'dataPackContract');
  if (hasOwn(contract, 'form') && contract.form !== 'bitspark.bundle-kind-contract/1') fail('schema_invalid', 'dataPackContract.form must be bitspark.bundle-kind-contract/1', 'dataPackContract.form');
  text(contract.kind, 'dataPackContract.kind');
  if (expectedKind !== undefined && contract.kind !== expectedKind) fail('schema_invalid', `contract kind must be ${expectedKind}`, 'dataPackContract.kind');
  const logical = validateKindSlotSchema(contract.logical, 'dataPackContract.logical');
  const materialized = validateKindSlotSchema(contract.materialized, 'dataPackContract.materialized');
  const slotMode = contract.slotMode ?? (contract.materializedSlots === 'transform' ? 'replace' : 'preserve');
  if (slotMode !== 'preserve' && slotMode !== 'augment' && slotMode !== 'replace') fail('schema_invalid', 'slotMode must be preserve, augment, or replace', 'dataPackContract.slotMode');
  return { form: 'bitspark.bundle-kind-contract/1', kind: contract.kind, logical, materialized, slotMode };
}

function resolveSlotSchema(schema, kind, phase = 'logical') {
  if (!schema) return undefined;
  if (typeof schema === 'function') return resolveSlotSchema(schema(kind), kind, phase);
  if (isRecord(schema) && hasOwn(schema, 'kind') && hasOwn(schema, 'logical') && hasOwn(schema, 'materialized')) return schema[phase];
  if (isRecord(schema) && hasOwn(schema, 'logical') && hasOwn(schema, 'materialized')) return schema[phase];
  if (isRecord(schema) && hasOwn(schema, 'ports') && hasOwn(schema, 'unknownPorts')) return schema;
  if (isRecord(schema)) return resolveSlotSchema(schema[kind], kind, phase);
  return undefined;
}

function normalizeSlotName(value, normalizer, path) {
  if (!normalizer) return value;
  return normalizeIdentityValue(value, normalizer, path);
}

function normalizeIdentityValue(value, normalizer, path) {
  if (typeof value !== 'string' && typeof value !== 'number') fail('schema_invalid', 'identity fact must be a string or number', path);
  let result = String(value).normalize('NFC');
  if (normalizer === 'path') {
    result = result.replaceAll('\\', '/');
    while (result.startsWith('./')) result = result.slice(2);
    if (!result || result.startsWith('/') || /^[A-Za-z]:\//.test(result) || result.split('/').includes('..')) fail('schema_invalid', 'path identity must be relative and normalized', path);
  }
  if (normalizer === 'package' || normalizer === 'lowercase' || normalizer === 'digest') result = result.trim().toLowerCase();
  return result;
}

function declarationIdentity(declaration, rule, path, schema, phase = 'logical') {
  if (!rule?.identity) return canonicalJson(declaration);
  if (rule.identity.kind === 'digest') return digestBundleDeclaration(declaration, schema, phase);
  const fact = declaration.facts.find(([name]) => name === rule.identity.name);
  if (!fact) fail('schema_invalid', `missing identity fact ${rule.identity.name}`, path);
  return normalizeIdentityValue(fact[1], rule.identity.normalize, `${path}.${rule.identity.name}`);
}

function normalizeSlotChildren(value, slot, path, active, schema, schemaResolver, phase) {
  const children = array(value, path);
  const rule = schema?.ports?.[slot] ?? schema?.unknownPortRule;
  if (rule) {
    if (children.length < rule.min) fail('schema_invalid', `requires at least ${rule.min} children`, path);
    if (rule.max !== 'many' && children.length > rule.max) fail('schema_invalid', `allows at most ${rule.max} children`, path);
  }
  const normalized = children.map((child, index) => validateBundleDeclarationInternal(child, `${path}[${index}]`, active, schemaResolver, phase));
  if (rule?.expectedKinds) for (const [index, child] of normalized.entries()) if (!rule.expectedKinds.includes(child.kind)) fail('schema_invalid', `child kind ${child.kind} is not allowed in ${slot}`, `${path}[${index}].kind`);
  if (!rule || rule.ordering === 'ordered') return normalized;
  const normalizedIdentity = normalized.map((child, index) => {
    if (rule.identity?.kind !== 'fact' || rule.identity.normalize === undefined) return child;
    const factIndex = child.facts.findIndex(([name]) => name === rule.identity.name);
    if (factIndex < 0) return child;
    const facts = child.facts.map((fact, current) => current === factIndex
      ? Object.freeze([fact[0], normalizeIdentityValue(fact[1], rule.identity.normalize, `${path}[${index}].${rule.identity.name}`)])
      : fact);
    return { ...child, facts };
  });
  const keyed = normalizedIdentity.map((child, index) => ({ child, index, key: declarationIdentity(child, rule, `${path}[${index}]`, schemaResolver, phase) }));
  keyed.sort((left, right) => {
    const keyOrder = compareCodeUnits(left.key, right.key);
    return keyOrder || compareCodeUnits(canonicalJson(left.child), canonicalJson(right.child));
  });
  if (rule.ordering === 'set') {
    for (let index = 1; index < keyed.length; index += 1) if (keyed[index - 1].key === keyed[index].key) fail('duplicate_entry', `duplicate child identity ${keyed[index].key}`, `${path}[${keyed[index].index}]`);
  }
  return keyed.map(({ child }) => child);
}

function validateBundleDeclarationInternal(value, path, active, schemaResolver, phase = 'logical') {
  const declaration = record(value, path);
  unknown(declaration, new Set(['kind', 'facts', 'slots']), path);
  text(declaration.kind, `${path}.kind`);
  if (active.has(declaration)) fail('bundle_cycle', `bundle declaration cycle at ${path}`, path);
  active.add(declaration);
  const normalizedFacts = canonicalizeBundleFactsInternal(declaration.facts, `${path}.facts`);
  const schemaValue = resolveSlotSchema(schemaResolver, declaration.kind, phase);
  const schema = schemaValue ? validateKindSlotSchema(schemaValue, `bundleDeclaration.schema.${phase}`) : undefined;
  const slots = record(declaration.slots, `${path}.slots`);
  const normalizedSlots = {};
  for (const [rawSlot, children] of Object.entries(slots).sort(([left], [right]) => compareCodeUnits(left, right))) {
    text(rawSlot, `${path}.slots.${rawSlot}`);
    const slot = normalizeSlotName(rawSlot, schema?.slotNameNormalization, `${path}.slots.${rawSlot}`);
    if (hasOwn(normalizedSlots, slot)) fail('duplicate_entry', `slot names normalize to the same value: ${rawSlot}`, `${path}.slots.${rawSlot}`);
    if (schema && !hasOwn(schema.ports, slot) && !schema.unknownPortRule && schema.unknownPorts === 'reject') fail('unknown_field', `unknown slot ${slot}`, `${path}.slots.${rawSlot}`);
    normalizedSlots[slot] = normalizeSlotChildren(children, slot, `${path}.slots.${rawSlot}`, active, schema, schemaResolver, phase);
  }
  if (schema) {
    for (const [slot, rule] of Object.entries(schema.ports)) {
      if (!hasOwn(normalizedSlots, slot)) {
        if (rule.min > 0) fail('schema_invalid', `missing required slot ${slot}`, `${path}.slots.${slot}`);
        normalizedSlots[slot] = [];
      }
    }
  }
  active.delete(declaration);
  return {
    kind: declaration.kind,
    facts: normalizedFacts,
    slots: Object.fromEntries(Object.entries(normalizedSlots).sort(([left], [right]) => compareCodeUnits(left, right))),
  };
}

export function validateBundleDeclaration(value, schema, phase = 'logical') {
  return validateBundleDeclarationInternal(value, 'bundleDeclaration', new Set(), schema, phase);
}

export function canonicalizeBundleDeclaration(value, schema, phase = 'logical') {
  return validateBundleDeclaration(value, schema, phase);
}

export function canonicalizeBundleSlots(value, kind, schema) {
  const checked = validateBundleDeclaration({ kind, facts: [], slots: value }, schema);
  return checked.slots;
}

export function digestBundleDeclaration(declaration, schema, phase = 'logical') {
  const checked = validateBundleDeclaration(declaration, schema, phase);
  const visit = (value) => {
    const slots = Object.fromEntries(Object.entries(value.slots).map(([name, children]) => [name, children.map(visit)]));
    return `sha256:${createHash('sha256').update(canonicalJson({ kind: value.kind, facts: value.facts, slots }), 'utf8').digest('hex')}`;
  };
  return visit(checked);
}

export function createBundleDeclaration(input = {}) {
  return validateBundleDeclaration(input);
}

function validateSource(value, path) {
  const source = record(value, path);
  if (source.type === 'git') {
    unknown(source, new Set(['type', 'repository', 'url', 'commit', 'treeDigest', 'subdirectory']), path);
    text(source.repository, `${path}.repository`); text(source.url, `${path}.url`); const commit = sha1(source.commit, `${path}.commit`);
    if (hasOwn(source, 'treeDigest')) digest(source.treeDigest, `${path}.treeDigest`);
    if (hasOwn(source, 'subdirectory')) safePath(source.subdirectory, `${path}.subdirectory`);
    return { ...source, commit };
  }
  if (source.type === 'artifact') {
    unknown(source, new Set(['type', 'uri', 'digest', 'mediaType']), path);
    text(source.uri, `${path}.uri`); digest(source.digest, `${path}.digest`); text(source.mediaType, `${path}.mediaType`);
    return source;
  }
  fail('source_invalid', 'type must be git or artifact', `${path}.type`);
}

function validateOutput(value, path) {
  const output = record(value, path);
  unknown(output, new Set(['name', 'path', 'required', 'kind']), path); text(output.name, `${path}.name`); safePath(output.path, `${path}.path`);
  if (hasOwn(output, 'required') && typeof output.required !== 'boolean') fail('schema_invalid', 'must be boolean', `${path}.required`);
  if (hasOwn(output, 'kind') && !OUTPUT_KINDS.has(output.kind)) fail('schema_invalid', 'unknown output kind', `${path}.kind`);
  return output;
}

function validateRequirement(value, path) {
  const requirement = record(value, path);
  unknown(requirement, new Set(['interface', 'version', 'contractCommit']), path); text(requirement.interface, `${path}.interface`); text(requirement.version, `${path}.version`);
  const result = { ...requirement };
  if (hasOwn(requirement, 'contractCommit')) result.contractCommit = sha1(requirement.contractCommit, `${path}.contractCommit`);
  return result;
}

function validatePick(value, path) {
  const pick = record(value, path);
  unknown(pick, new Set(['id', 'role', 'kind', 'version', 'exclusive', 'source', 'fulfils', 'dependsOn', 'buildProfile', 'outputs']), path);
  text(pick.id, `${path}.id`); text(pick.role, `${path}.role`); if (!KINDS.has(pick.kind)) fail('schema_invalid', 'unknown pick kind', `${path}.kind`); if (pick.kind === 'interface' || hasOwn(pick, 'version')) text(pick.version, `${path}.version`); if (typeof pick.exclusive !== 'boolean') fail('schema_invalid', 'must be a boolean', `${path}.exclusive`); const source = validateSource(pick.source, `${path}.source`);
  const result = { ...pick, source };
  if (hasOwn(pick, 'fulfils')) { const fulfils = array(pick.fulfils, `${path}.fulfils`).map((value, index) => validateRequirement(value, `${path}.fulfils[${index}]`)); result.fulfils = sortSet(fulfils); }
  if (hasOwn(pick, 'dependsOn')) { array(pick.dependsOn, `${path}.dependsOn`); uniqueStrings(pick.dependsOn, `${path}.dependsOn`); result.dependsOn = sortSet(pick.dependsOn); }
  if (hasOwn(pick, 'buildProfile')) text(pick.buildProfile, `${path}.buildProfile`);
  if (hasOwn(pick, 'outputs')) {
    const names = new Set(); array(pick.outputs, `${path}.outputs`).forEach((value, index) => { const output = validateOutput(value, `${path}.outputs[${index}]`); if (names.has(output.name)) fail('duplicate_entry', `duplicate output ${output.name}`, `${path}.outputs[${index}].name`); names.add(output.name); });
  }
  return result;
}

function validatePolicy(value, path) {
  const policy = record(value, path); unknown(policy, new Set(['network', 'allowedHosts', 'limits']), path);
  if (!['off', 'allowlist', 'required'].includes(policy.network)) fail('policy_invalid', 'network must be off, allowlist, or required', `${path}.network`);
  const result = { ...policy };
  if (hasOwn(policy, 'allowedHosts')) { array(policy.allowedHosts, `${path}.allowedHosts`); uniqueStrings(policy.allowedHosts, `${path}.allowedHosts`); result.allowedHosts = sortSet(policy.allowedHosts); }
  if (hasOwn(policy, 'limits')) { const limits = record(policy.limits, `${path}.limits`); for (const [key, value] of Object.entries(limits)) if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) fail('policy_invalid', 'limit must be a finite non-negative number', `${path}.limits.${key}`); }
  if (policy.network === 'allowlist' && (!Array.isArray(policy.allowedHosts) || policy.allowedHosts.length === 0)) fail('policy_invalid', 'allowlist requires allowedHosts', `${path}.allowedHosts`);
  return result;
}

function validateLockInternal(value, checkEmbeddedDigest) {
  const lock = record(value, 'lock'); unknown(lock, new Set(['form', 'compositionId', 'family', 'product', 'profile', 'picks', 'inputs', 'policy', 'digest']), 'lock');
  if (lock.form !== lockForm) fail('schema_invalid', `must be ${lockForm}`, 'lock.form'); text(lock.compositionId, 'lock.compositionId'); text(lock.family, 'lock.family'); text(lock.product, 'lock.product'); if (hasOwn(lock, 'profile')) text(lock.profile, 'lock.profile');
  const picks = array(lock.picks, 'lock.picks'); if (picks.length === 0) fail('schema_invalid', 'must contain at least one pick', 'lock.picks');
  const ids = new Set(); const roles = new Map();
  const normalizedPicks = picks.map((value, index) => {
    const pick = validatePick(value, `lock.picks[${index}]`);
    if (ids.has(pick.id)) fail('duplicate_entry', `duplicate pick id ${pick.id}`, `lock.picks[${index}].id`); ids.add(pick.id);
    if (roles.has(pick.role) && (roles.get(pick.role) || pick.exclusive)) fail('duplicate_entry', `duplicate exclusive role ${pick.role}`, `lock.picks[${index}].role`);
    roles.set(pick.role, roles.get(pick.role) || pick.exclusive); return pick;
  });
  let normalizedInputs;
  if (hasOwn(lock, 'inputs')) {
    const names = new Set();
    normalizedInputs = array(lock.inputs, 'lock.inputs').map((value, index) => {
      const input = record(value, `lock.inputs[${index}]`); unknown(input, new Set(['name', 'digest', 'mediaType']), `lock.inputs[${index}]`); text(input.name, `lock.inputs[${index}].name`); digest(input.digest, `lock.inputs[${index}].digest`); text(input.mediaType, `lock.inputs[${index}].mediaType`);
      if (names.has(input.name)) fail('duplicate_entry', `duplicate input ${input.name}`, `lock.inputs[${index}].name`); names.add(input.name); return input;
    });
  }
  const normalizedPolicy = hasOwn(lock, 'policy') ? validatePolicy(lock.policy, 'lock.policy') : undefined;
  const normalized = { ...lock, picks: normalizedPicks };
  if (normalizedInputs !== undefined) normalized.inputs = normalizedInputs;
  if (normalizedPolicy !== undefined) normalized.policy = normalizedPolicy;
  if (hasOwn(lock, 'digest')) digest(lock.digest, 'lock.digest');
  for (const pick of normalizedPicks) for (const [index, requirement] of (pick.fulfils ?? []).entries()) {
    const target = normalizedPicks.find((candidate) => candidate.id === requirement.interface || candidate.role === requirement.interface);
    if (!target) fail('interface_requirement_unsatisfied', `no selected interface named ${requirement.interface}`, `lock.picks.${pick.id}.fulfils[${index}]`);
    if (target.kind !== 'interface') fail('interface_requirement_unsatisfied', `${requirement.interface} is not an interface pick`, `lock.picks.${pick.id}.fulfils[${index}].interface`);
    if (target.version !== requirement.version) fail('interface_requirement_unsatisfied', `interface version does not match ${requirement.interface}`, `lock.picks.${pick.id}.fulfils[${index}].version`);
    if (requirement.contractCommit && (target.source.type !== 'git' || target.source.commit !== requirement.contractCommit)) fail('interface_requirement_unsatisfied', `contract commit does not match ${requirement.interface}`, `lock.picks.${pick.id}.fulfils[${index}].contractCommit`);
  }
  if (checkEmbeddedDigest && hasOwn(normalized, 'digest') && normalized.digest !== digestLock(normalized)) fail('lock_digest_mismatch', 'does not match the canonical lock digest', 'lock.digest');
  return normalized;
}

export function validateLock(value) { return validateLockInternal(value, true); }

const withoutDigest = (lock) => { const copy = { ...lock }; delete copy.digest; return copy; };
export function digestLock(lock) { const checked = validateLockInternal(lock, false); return `sha256:${createHash('sha256').update(canonicalJson(withoutDigest(checked)), 'utf8').digest('hex')}`; }
export function createLock(input = {}) { const lock = { ...input, form: input.form ?? lockForm }; delete lock.digest; const checked = validateLockInternal(lock, false); return { ...checked, digest: digestLock(checked) }; }

function validateBundleOutput(value, path) {
  const output = record(value, path); unknown(output, new Set(['archivePath', 'format', 'mode', 'includeEvidence', 'includeTestReports', 'rootDirectory']), path); text(output.archivePath, `${path}.archivePath`); if (output.archivePath.includes('\0')) fail('unsafe_output_path', 'cannot contain NUL', `${path}.archivePath`); if (output.format !== 'zip') fail('schema_invalid', 'format must be zip', `${path}.format`); if (!MODES.has(output.mode)) fail('schema_invalid', 'unknown bundle mode', `${path}.mode`); if (typeof output.includeEvidence !== 'boolean') fail('schema_invalid', 'must be boolean', `${path}.includeEvidence`); if (typeof output.includeTestReports !== 'boolean') fail('schema_invalid', 'must be boolean', `${path}.includeTestReports`); safePath(output.rootDirectory, `${path}.rootDirectory`); return output;
}

function validateBuild(value, path) { const build = record(value, path); unknown(build, new Set(['installDependencies', 'runTests', 'failOnTestFailure', 'cleanCheckout', 'cachePolicy', 'sourceDateEpoch']), path); for (const key of ['installDependencies', 'runTests', 'failOnTestFailure', 'cleanCheckout']) if (typeof build[key] !== 'boolean') fail('schema_invalid', 'must be boolean', `${path}.${key}`); if (!['disabled', 'read-only', 'read-write'].includes(build.cachePolicy)) fail('policy_invalid', 'unknown cache policy', `${path}.cachePolicy`); if (hasOwn(build, 'sourceDateEpoch')) integer(build.sourceDateEpoch, `${path}.sourceDateEpoch`); return build; }
function validateVerification(value, path) { const verification = record(value, path); unknown(verification, new Set(['verifyGitCommit', 'verifyTreeDigest', 'verifyInterfaceClaims', 'reopenArchive', 'maxArchiveBytes']), path); for (const key of ['verifyGitCommit', 'verifyTreeDigest', 'verifyInterfaceClaims', 'reopenArchive']) if (typeof verification[key] !== 'boolean') fail('schema_invalid', 'must be boolean', `${path}.${key}`); if (hasOwn(verification, 'maxArchiveBytes')) integer(verification.maxArchiveBytes, `${path}.maxArchiveBytes`, 1); return verification; }
function validateExecution(value, path) { const execution = record(value, path); unknown(execution, new Set(['workDirectory', 'network', 'allowedHosts', 'timeoutMs', 'environment']), path); if (hasOwn(execution, 'workDirectory')) text(execution.workDirectory, `${path}.workDirectory`); if (!['off', 'allowlist', 'required'].includes(execution.network)) fail('policy_invalid', 'invalid network policy', `${path}.network`); const result = { ...execution }; if (hasOwn(execution, 'allowedHosts')) { array(execution.allowedHosts, `${path}.allowedHosts`); uniqueStrings(execution.allowedHosts, `${path}.allowedHosts`); result.allowedHosts = sortSet(execution.allowedHosts); } if (hasOwn(execution, 'timeoutMs')) integer(execution.timeoutMs, `${path}.timeoutMs`, 1); if (hasOwn(execution, 'environment')) { const environment = record(execution.environment, `${path}.environment`); for (const [key, value] of Object.entries(environment)) if (typeof value !== 'string') fail('schema_invalid', 'environment values must be strings', `${path}.environment.${key}`); } if (execution.network === 'allowlist' && (!Array.isArray(execution.allowedHosts) || execution.allowedHosts.length === 0)) fail('policy_invalid', 'allowlist requires allowedHosts', `${path}.allowedHosts`); return result; }
function validateNetworkCompatibility(policy, execution) {
  if (!execution) return;
  // A missing lock policy has the same restrictive meaning as the planner's
  // default. Requests must never gain network access merely by omitting it.
  const effectivePolicy = policy ?? { network: 'off' };
  const rank = { off: 0, allowlist: 1, required: 2 };
  if (rank[execution.network] > rank[effectivePolicy.network]) fail('policy_invalid', 'execution network policy is broader than the lock policy', 'request.execution.network');
  if (effectivePolicy.network === 'allowlist' && execution.network === 'allowlist') {
    const permitted = new Set(effectivePolicy.allowedHosts ?? []);
    for (const host of execution.allowedHosts ?? []) if (!permitted.has(host)) fail('policy_invalid', `execution host ${host} is outside the lock allowlist`, 'request.execution.allowedHosts');
  }
}

export function validateBundleRequest(value) {
  const request = record(value, 'request'); unknown(request, new Set(['form', 'lock', 'expectedLockDigest', 'profile', 'output', 'build', 'verification', 'execution']), 'request'); if (request.form !== bundleRequestForm) fail('schema_invalid', `must be ${bundleRequestForm}`, 'request.form'); const checkedLock = validateLock(request.lock); const lockDigest = digestLock(checkedLock); if (hasOwn(request, 'expectedLockDigest')) digest(request.expectedLockDigest, 'request.expectedLockDigest'); if (request.expectedLockDigest && request.expectedLockDigest !== lockDigest) fail('lock_digest_mismatch', 'does not match the canonical lock digest', 'request.expectedLockDigest'); if (hasOwn(request, 'profile')) text(request.profile, 'request.profile'); validateBundleOutput(request.output, 'request.output'); if (hasOwn(request, 'build')) validateBuild(request.build, 'request.build'); if (hasOwn(request, 'verification')) validateVerification(request.verification, 'request.verification'); const execution = hasOwn(request, 'execution') ? validateExecution(request.execution, 'request.execution') : undefined; validateNetworkCompatibility(checkedLock.policy, execution); return { ...request, lock: checkedLock, ...(execution === undefined ? {} : { execution }) };
}

export function requestIdentity(request) {
  const checked = validateBundleRequest(request);
  const identity = JSON.parse(JSON.stringify(checked));
  delete identity.output.archivePath;
  if (identity.execution !== undefined) {
    delete identity.execution.workDirectory;
    delete identity.execution.environment;
    if (Object.keys(identity.execution).length === 0) delete identity.execution;
  }
  return identity;
}
export function digestBundleRequest(request) { return `sha256:${createHash('sha256').update(canonicalJson(requestIdentity(request)), 'utf8').digest('hex')}`; }
export function createBundleRequest(input = {}) { return validateBundleRequest({ ...input, form: input.form ?? bundleRequestForm }); }

function validateTool(value, path) { const tool = record(value, path); unknown(tool, new Set(['repository', 'commit', 'version']), path); text(tool.repository, `${path}.repository`); sha1(tool.commit, `${path}.commit`); text(tool.version, `${path}.version`); return tool; }

export function validateAuditReport(value) {
  const report = record(value, 'audit');
  unknown(report, new Set(['form', 'reportId', 'status', 'startedAt', 'finishedAt', 'compositionId', 'lockDigest', 'tool', 'findings', 'sources', 'limitations']), 'audit');
  if (report.form !== auditReportForm) fail('schema_invalid', `must be ${auditReportForm}`, 'audit.form');
  text(report.reportId, 'audit.reportId'); if (!['passed', 'failed', 'inconclusive'].includes(report.status)) fail('schema_invalid', 'invalid audit status', 'audit.status');
  dateTime(report.startedAt, 'audit.startedAt'); dateTime(report.finishedAt, 'audit.finishedAt'); if (hasOwn(report, 'compositionId')) text(report.compositionId, 'audit.compositionId'); if (hasOwn(report, 'lockDigest')) digest(report.lockDigest, 'audit.lockDigest'); if (hasOwn(report, 'tool')) validateTool(report.tool, 'audit.tool');
  array(report.findings, 'audit.findings').forEach((value, index) => { const item = record(value, `audit.findings[${index}]`); unknown(item, new Set(['code', 'severity', 'message', 'subject', 'details']), `audit.findings[${index}]`); text(item.code, `audit.findings[${index}].code`); if (!['error', 'warning', 'info'].includes(item.severity)) fail('schema_invalid', 'invalid finding severity', `audit.findings[${index}].severity`); text(item.message, `audit.findings[${index}].message`); if (hasOwn(item, 'subject')) text(item.subject, `audit.findings[${index}].subject`); if (hasOwn(item, 'details')) record(item.details, `audit.findings[${index}].details`); });
  array(report.sources, 'audit.sources').forEach((value, index) => { const item = record(value, `audit.sources[${index}]`); unknown(item, new Set(['kind', 'reference', 'digest']), `audit.sources[${index}]`); if (!['repository', 'lock', 'result', 'deployment'].includes(item.kind)) fail('schema_invalid', 'invalid audit source kind', `audit.sources[${index}].kind`); text(item.reference, `audit.sources[${index}].reference`); if (hasOwn(item, 'digest')) digest(item.digest, `audit.sources[${index}].digest`); });
  array(report.limitations, 'audit.limitations').forEach((value, index) => text(value, `audit.limitations[${index}]`)); return report;
}
export function createAuditReport(input = {}) { return validateAuditReport({ ...input, form: input.form ?? auditReportForm }); }

export function planComposition(lock) {
  const checked = validateLock(lock); const picks = checked.picks; const byId = new Map(picks.map((pick) => [pick.id, pick])); const indegree = new Map(picks.map((pick) => [pick.id, 0])); const dependents = new Map(picks.map((pick) => [pick.id, []]));
  for (const pick of picks) for (const dependency of (pick.dependsOn ?? [])) { if (!byId.has(dependency)) fail('dependency_missing', `pick depends on unknown pick ${dependency}`, `lock.picks.${pick.id}.dependsOn`); indegree.set(pick.id, indegree.get(pick.id) + 1); dependents.get(dependency).push(pick.id); }
  const sourceOrder = new Map(picks.map((pick, index) => [pick.id, index])); const ready = picks.filter((pick) => indegree.get(pick.id) === 0).map((pick) => pick.id); const order = []; const layers = [];
  while (ready.length > 0) {
    const current = ready.splice(0, ready.length).sort((left, right) => sourceOrder.get(left) - sourceOrder.get(right));
    layers.push(current.slice());
    for (const id of current) { order.push(id); for (const dependent of dependents.get(id)) { indegree.set(dependent, indegree.get(dependent) - 1); if (indegree.get(dependent) === 0) ready.push(dependent); } }
  }
  if (order.length !== picks.length) fail('dependency_cycle', 'pick dependency graph contains a cycle', 'lock.picks');
  return { order, layers, picks: order.map((id) => byId.get(id)), profile: checked.profile, policy: checked.policy ?? { network: 'off' } };
}

export function validateBundleManifest(value) {
  const manifest = record(value, 'manifest');
  unknown(manifest, new Set(['form', 'bundleId', 'compositionId', 'family', 'product', 'lockDigest', 'tool', 'mode', 'components', 'files', 'entrypoints', 'reproducibility']), 'manifest');
  if (manifest.form !== bundleManifestForm) fail('schema_invalid', `must be ${bundleManifestForm}`, 'manifest.form');
  for (const key of ['bundleId', 'compositionId', 'family', 'product']) text(manifest[key], `manifest.${key}`);
  digest(manifest.lockDigest, 'manifest.lockDigest'); validateTool(manifest.tool, 'manifest.tool');
  if (!MODES.has(manifest.mode)) fail('schema_invalid', 'unknown bundle mode', 'manifest.mode');
  const components = array(manifest.components, 'manifest.components'); const componentIds = new Set();
  components.forEach((value, index) => {
    const item = record(value, `manifest.components[${index}]`);
    unknown(item, new Set(['pickId', 'role', 'kind', 'repository', 'commit', 'sourceDigest', 'artifactDigest', 'buildProfile', 'outputRoots']), `manifest.components[${index}]`);
    text(item.pickId, `manifest.components[${index}].pickId`); text(item.role, `manifest.components[${index}].role`); text(item.kind, `manifest.components[${index}].kind`);
    if (componentIds.has(item.pickId)) fail('duplicate_entry', `duplicate component ${item.pickId}`, `manifest.components[${index}].pickId`); componentIds.add(item.pickId);
    if (hasOwn(item, 'repository')) text(item.repository, `manifest.components[${index}].repository`); if (hasOwn(item, 'commit')) sha1(item.commit, `manifest.components[${index}].commit`);
    for (const key of ['sourceDigest', 'artifactDigest']) if (hasOwn(item, key)) digest(item[key], `manifest.components[${index}].${key}`);
    if (hasOwn(item, 'buildProfile')) text(item.buildProfile, `manifest.components[${index}].buildProfile`);
    array(item.outputRoots, `manifest.components[${index}].outputRoots`).forEach((root, rootIndex) => safePath(root, `manifest.components[${index}].outputRoots[${rootIndex}]`));
  });
  const files = array(manifest.files, 'manifest.files'); const paths = new Set();
  files.forEach((value, index) => {
    const item = record(value, `manifest.files[${index}]`); unknown(item, new Set(['path', 'size', 'sha256', 'component', 'kind', 'type', 'target']), `manifest.files[${index}]`);
    safePath(item.path, `manifest.files[${index}].path`); integer(item.size, `manifest.files[${index}].size`); digest(item.sha256, `manifest.files[${index}].sha256`);
    if (!(OUTPUT_KINDS.has(item.kind) || item.kind === 'manifest')) fail('schema_invalid', 'unknown file kind', `manifest.files[${index}].kind`);
    if (hasOwn(item, 'type') && item.type !== 'file' && item.type !== 'symlink') fail('schema_invalid', 'unknown file type', `manifest.files[${index}].type`);
    if ((item.type ?? 'file') === 'symlink') {
      symlinkTarget(item.target, `manifest.files[${index}].target`);
    } else if (hasOwn(item, 'target')) {
      fail('schema_invalid', 'file targets are only valid for symlinks', `manifest.files[${index}].target`);
    }
    if (paths.has(item.path)) fail('duplicate_entry', `duplicate file ${item.path}`, `manifest.files[${index}].path`); paths.add(item.path);
    if (hasOwn(item, 'component')) { text(item.component, `manifest.files[${index}].component`); if (!componentIds.has(item.component)) fail('manifest_invalid', 'file references unknown component', `manifest.files[${index}].component`); }
  });
  array(manifest.entrypoints, 'manifest.entrypoints').forEach((value, index) => { const item = record(value, `manifest.entrypoints[${index}]`); unknown(item, new Set(['name', 'path', 'component']), `manifest.entrypoints[${index}]`); text(item.name, `manifest.entrypoints[${index}].name`); safePath(item.path, `manifest.entrypoints[${index}].path`); text(item.component, `manifest.entrypoints[${index}].component`); if (!componentIds.has(item.component)) fail('manifest_invalid', 'entrypoint references unknown component', `manifest.entrypoints[${index}].component`); });
  const reproducibility = record(manifest.reproducibility, 'manifest.reproducibility'); unknown(reproducibility, new Set(['mode', 'deterministicArchive', 'sourceDateEpoch', 'environmentPinned', 'limitations']), 'manifest.reproducibility');
  if (!['portable-source', 'host-runtime', 'pinned-runtime'].includes(reproducibility.mode)) fail('schema_invalid', 'reproducibility.mode must be portable-source, host-runtime, or pinned-runtime', 'manifest.reproducibility.mode');
  if (typeof reproducibility.deterministicArchive !== 'boolean' || typeof reproducibility.environmentPinned !== 'boolean') fail('schema_invalid', 'reproducibility flags must be boolean', 'manifest.reproducibility'); integer(reproducibility.sourceDateEpoch, 'manifest.reproducibility.sourceDateEpoch'); array(reproducibility.limitations, 'manifest.reproducibility.limitations').forEach((item, index) => text(item, `manifest.reproducibility.limitations[${index}]`));
  return manifest;
}
export function createBundleManifest(input = {}) { return validateBundleManifest({ ...input, form: input.form ?? bundleManifestForm }); }

function validateStep(value, path) {
  const step = record(value, path); unknown(step, new Set(['status', 'operation', 'exitCode', 'stdoutDigest', 'stderrDigest', 'durationMs']), path);
  if (!['passed', 'failed', 'skipped'].includes(step.status)) fail('schema_invalid', 'invalid step status', `${path}.status`); text(step.operation, `${path}.operation`);
  if (hasOwn(step, 'exitCode')) integer(step.exitCode, `${path}.exitCode`); for (const key of ['stdoutDigest', 'stderrDigest']) if (hasOwn(step, key)) digest(step[key], `${path}.${key}`); if (hasOwn(step, 'durationMs')) integer(step.durationMs, `${path}.durationMs`); return step;
}

export function validateBundleResult(value) {
  const result = record(value, 'result'); unknown(result, new Set(['form', 'resultId', 'status', 'startedAt', 'finishedAt', 'compositionId', 'lockDigest', 'requestDigest', 'tool', 'archive', 'components', 'diagnostics', 'environment', 'limitations']), 'result');
  if (result.form !== bundleResultForm) fail('schema_invalid', `must be ${bundleResultForm}`, 'result.form'); text(result.resultId, 'result.resultId'); if (!RESULT_STATUSES.has(result.status)) fail('schema_invalid', 'invalid result status', 'result.status');
  dateTime(result.startedAt, 'result.startedAt'); dateTime(result.finishedAt, 'result.finishedAt'); text(result.compositionId, 'result.compositionId'); digest(result.lockDigest, 'result.lockDigest'); digest(result.requestDigest, 'result.requestDigest'); validateTool(result.tool, 'result.tool');
  if (hasOwn(result, 'archive')) { const archive = record(result.archive, 'result.archive'); unknown(archive, new Set(['path', 'sha256', 'bytes', 'manifestDigest']), 'result.archive'); text(archive.path, 'result.archive.path'); digest(archive.sha256, 'result.archive.sha256'); integer(archive.bytes, 'result.archive.bytes'); digest(archive.manifestDigest, 'result.archive.manifestDigest'); }
  array(result.components, 'result.components').forEach((value, index) => {
    const item = record(value, `result.components[${index}]`); unknown(item, new Set(['pickId', 'role', 'source', 'status', 'build', 'tests', 'outputs']), `result.components[${index}]`); text(item.pickId, `result.components[${index}].pickId`); text(item.role, `result.components[${index}].role`);
    const source = record(item.source, `result.components[${index}].source`); unknown(source, new Set(['repository', 'commit', 'treeDigest', 'artifactDigest']), `result.components[${index}].source`); if (hasOwn(source, 'repository')) text(source.repository, `result.components[${index}].source.repository`); if (hasOwn(source, 'commit')) sha1(source.commit, `result.components[${index}].source.commit`); for (const key of ['treeDigest', 'artifactDigest']) if (hasOwn(source, key)) digest(source[key], `result.components[${index}].source.${key}`);
    if (!['succeeded', 'failed', 'skipped'].includes(item.status)) fail('schema_invalid', 'invalid component status', `result.components[${index}].status`); if (hasOwn(item, 'build')) validateStep(item.build, `result.components[${index}].build`); if (hasOwn(item, 'tests')) validateStep(item.tests, `result.components[${index}].tests`);
    array(item.outputs, `result.components[${index}].outputs`).forEach((output, outputIndex) => { const entry = record(output, `result.components[${index}].outputs[${outputIndex}]`); unknown(entry, new Set(['name', 'path', 'sha256', 'bytes', 'present']), `result.components[${index}].outputs[${outputIndex}]`); text(entry.name, `result.components[${index}].outputs[${outputIndex}].name`); safePath(entry.path, `result.components[${index}].outputs[${outputIndex}].path`); if (hasOwn(entry, 'sha256')) digest(entry.sha256, `result.components[${index}].outputs[${outputIndex}].sha256`); if (hasOwn(entry, 'bytes')) integer(entry.bytes, `result.components[${index}].outputs[${outputIndex}].bytes`); if (typeof entry.present !== 'boolean') fail('schema_invalid', 'must be boolean', `result.components[${index}].outputs[${outputIndex}].present`); });
  });
  array(result.diagnostics, 'result.diagnostics').forEach((value, index) => { const item = record(value, `result.diagnostics[${index}]`); unknown(item, new Set(['code', 'message', 'pickId', 'path', 'details']), `result.diagnostics[${index}]`); text(item.code, `result.diagnostics[${index}].code`); text(item.message, `result.diagnostics[${index}].message`); if (hasOwn(item, 'pickId')) text(item.pickId, `result.diagnostics[${index}].pickId`); if (hasOwn(item, 'path')) safePath(item.path, `result.diagnostics[${index}].path`); if (hasOwn(item, 'details')) record(item.details, `result.diagnostics[${index}].details`); });
  const environment = record(result.environment, 'result.environment'); unknown(environment, new Set(['form', 'facts']), 'result.environment'); if (environment.form !== machineFactValuesForm) fail('schema_invalid', `must be ${machineFactValuesForm}`, 'result.environment.form'); const facts = record(environment.facts, 'result.environment.facts'); if (Object.keys(facts).length === 0) fail('schema_invalid', 'must contain at least one fact', 'result.environment.facts'); for (const [key, value] of Object.entries(facts)) { text(key, `result.environment.facts.${key}`); text(value, `result.environment.facts.${key}`); }
  array(result.limitations, 'result.limitations').forEach((item, index) => text(item, `result.limitations[${index}]`)); return result;
}
export function createBundleResult(input = {}) { return validateBundleResult({ ...input, form: input.form ?? bundleResultForm }); }

// Repository roles are domain-owned names. The composition layer validates their stable lower-kebab token shape and
// leaves the meaning to the declaring repository. Lock roles identify composition slots and may therefore differ.
const REPOSITORY_ROLE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const FACT_READ_AS = new Set(['text', 'dot-separated numeric version']);
const MACHINE_FACT_NAMES = new Set(['os', 'architecture', 'node', 'npm', 'git', 'executor', 'machine']);

const absolutePath = (value, path) => {
  text(value, path);
  if (!(/^(?:[A-Za-z]:[\\/]|\/)/.test(value))) fail('source_invalid', 'must be an absolute path', path);
  return value;
};

export function validateRepositoryRole(value) {
  const role = record(value, 'repositoryRole');
  unknown(role, new Set(['schema', 'role', 'serves', 'uses']), 'repositoryRole');
  if (role.schema !== repositoryRoleForm) fail('schema_invalid', `must be ${repositoryRoleForm}`, 'repositoryRole.schema');
  if (typeof role.role !== 'string' || !REPOSITORY_ROLE.test(role.role)) fail('schema_invalid', 'must be a lower-kebab repository role', 'repositoryRole.role');
  for (const key of ['serves', 'uses']) { array(role[key], `repositoryRole.${key}`); uniqueStrings(role[key], `repositoryRole.${key}`); }
  return role;
}

function validateFactRequirement(value, path) {
  const requirement = record(value, path);
  unknown(requirement, new Set(['name', 'atLeast', 'equals']), path);
  text(requirement.name, `${path}.name`);
  const hasAtLeast = hasOwn(requirement, 'atLeast');
  const hasEquals = hasOwn(requirement, 'equals');
  if (hasAtLeast === hasEquals) fail('schema_invalid', 'requires exactly one of atLeast or equals', path);
  if (hasAtLeast) { text(requirement.atLeast, `${path}.atLeast`); if (!/^\d+(?:\.\d+)*$/.test(requirement.atLeast)) fail('schema_invalid', 'atLeast must be dot-separated numbers', `${path}.atLeast`); }
  if (hasEquals) text(requirement.equals, `${path}.equals`);
  return requirement;
}

function compareNumericVersion(actual, required) {
  const left = actual.split('.').map(Number);
  const right = required.split('.').map(Number);
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) { const difference = (left[index] ?? 0) - (right[index] ?? 0); if (difference !== 0) return difference; }
  return 0;
}

function validateTarget(value, path) {
  const target = record(value, path);
  unknown(target, new Set(['purpose', 'description', 'args', 'argsRequired', 'children', 'commands', 'requires']), path);
  text(target.purpose, `${path}.purpose`);
  if (hasOwn(target, 'description')) text(target.description, `${path}.description`);
  if (hasOwn(target, 'args') && typeof target.args !== 'boolean') fail('schema_invalid', 'must be boolean', `${path}.args`);
  if (hasOwn(target, 'argsRequired') && typeof target.argsRequired !== 'boolean') fail('schema_invalid', 'must be boolean', `${path}.argsRequired`);
  if (target.argsRequired === true && target.args !== true) fail('schema_invalid', 'argsRequired requires args to be true', path);
  const hasChildren = hasOwn(target, 'children');
  const hasCommands = hasOwn(target, 'commands');
  if (!hasChildren && !hasCommands) fail('schema_invalid', 'must declare commands or children', path);
  if (hasChildren) { array(target.children, `${path}.children`); uniqueStrings(target.children, `${path}.children`); }
  if (hasCommands) {
    const commands = record(target.commands, `${path}.commands`);
    if (Object.keys(commands).length === 0) fail('schema_invalid', 'must declare at least one command form', `${path}.commands`);
    for (const [name, command] of Object.entries(commands)) { array(command, `${path}.commands.${name}`); if (command.length === 0) fail('schema_invalid', 'command must not be empty', `${path}.commands.${name}`); command.forEach((arg, index) => text(arg, `${path}.commands.${name}[${index}]`)); }
  }
  if (hasOwn(target, 'requires')) {
    const requires = record(target.requires, `${path}.requires`); unknown(requires, new Set(['facts', 'secrets', 'needs']), `${path}.requires`);
    if (hasOwn(requires, 'facts')) { array(requires.facts, `${path}.requires.facts`); const seen = new Set(); requires.facts.forEach((item, index) => { const requirement = validateFactRequirement(item, `${path}.requires.facts[${index}]`); if (seen.has(requirement.name)) fail('duplicate_entry', `duplicate fact ${requirement.name}`, `${path}.requires.facts[${index}]`); seen.add(requirement.name); }); }
    if (hasOwn(requires, 'secrets')) {
      array(requires.secrets, `${path}.requires.secrets`);
      const seen = new Set();
      requires.secrets.forEach((item, index) => {
        const secret = record(item, `${path}.requires.secrets[${index}]`);
        unknown(secret, new Set(['use', 'command', 'tool', 'reach']), `${path}.requires.secrets[${index}]`);
        text(secret.use, `${path}.requires.secrets[${index}].use`); integer(secret.command, `${path}.requires.secrets[${index}].command`); text(secret.tool, `${path}.requires.secrets[${index}].tool`); text(secret.reach, `${path}.requires.secrets[${index}].reach`);
        const identity = canonicalJson(secret);
        if (seen.has(identity)) fail('duplicate_entry', 'duplicate secret requirement', `${path}.requires.secrets[${index}]`);
        seen.add(identity);
      });
    }
    if (hasOwn(requires, 'needs')) {
      array(requires.needs, `${path}.requires.needs`);
      const seen = new Set();
      requires.needs.forEach((item, index) => {
        const need = record(item, `${path}.requires.needs[${index}]`);
        const keys = Object.keys(need);
        if (hasOwn(need, 'program')) { if (keys.length !== 1) fail('schema_invalid', 'program need cannot have extra fields', `${path}.requires.needs[${index}]`); unknown(need, new Set(['program']), `${path}.requires.needs[${index}]`); text(need.program, `${path}.requires.needs[${index}].program`); }
        else if (hasOwn(need, 'repository')) { if (keys.length !== 2 || !hasOwn(need, 'commit')) fail('schema_invalid', 'repository need requires repository and commit', `${path}.requires.needs[${index}]`); unknown(need, new Set(['repository', 'commit']), `${path}.requires.needs[${index}]`); text(need.repository, `${path}.requires.needs[${index}].repository`); sha1(need.commit, `${path}.requires.needs[${index}].commit`); }
        else if (hasOwn(need, 'address')) { if (keys.length !== 1) fail('schema_invalid', 'address need cannot have extra fields', `${path}.requires.needs[${index}]`); unknown(need, new Set(['address']), `${path}.requires.needs[${index}]`); text(need.address, `${path}.requires.needs[${index}].address`); }
        else if (hasOwn(need, 'secret')) { if (keys.length !== 1) fail('schema_invalid', 'secret need cannot have extra fields', `${path}.requires.needs[${index}]`); unknown(need, new Set(['secret']), `${path}.requires.needs[${index}]`); text(need.secret, `${path}.requires.needs[${index}].secret`); }
        else fail('schema_invalid', 'need must be a program, repository, address, or secret', `${path}.requires.needs[${index}]`);
        const identity = canonicalJson(need);
        if (seen.has(identity)) fail('duplicate_entry', 'duplicate need', `${path}.requires.needs[${index}]`);
        seen.add(identity);
      });
    }
  }
  return target;
}

function validateRepositoryTargetSource(value, path) {
  const source = record(value, path);
  unknown(source, new Set(['id', 'repository', 'role', 'pathVariable']), path);
  text(source.id, `${path}.id`);
  text(source.repository, `${path}.repository`);
  if (typeof source.role !== 'string' || !REPOSITORY_ROLE.test(source.role)) fail('schema_invalid', 'must be a lower-kebab repository role', `${path}.role`);
  text(source.pathVariable, `${path}.pathVariable`);
  if (!/^[A-Z][A-Z0-9_]*$/.test(source.pathVariable)) fail('schema_invalid', 'pathVariable must be an environment variable name', `${path}.pathVariable`);
  return source;
}

export function validateRepositoryTargets(value) {
  const targets = record(value, 'repositoryTargets');
  unknown(targets, new Set(['form', 'sources', 'targets']), 'repositoryTargets');
  if (targets.form !== repositoryTargetsForm) fail('schema_invalid', `must be ${repositoryTargetsForm}`, 'repositoryTargets.form');
  array(targets.sources, 'repositoryTargets.sources');
  const sourceIds = new Set();
  const pathVariables = new Set();
  targets.sources.forEach((source, index) => {
    const checked = validateRepositoryTargetSource(source, `repositoryTargets.sources[${index}]`);
    if (sourceIds.has(checked.id)) fail('duplicate_entry', `duplicate source ${checked.id}`, `repositoryTargets.sources[${index}].id`);
    if (pathVariables.has(checked.pathVariable)) fail('duplicate_entry', `duplicate path variable ${checked.pathVariable}`, `repositoryTargets.sources[${index}].pathVariable`);
    sourceIds.add(checked.id);
    pathVariables.add(checked.pathVariable);
  });
  const entries = record(targets.targets, 'repositoryTargets.targets');
  if (Object.keys(entries).length === 0) fail('schema_invalid', 'must declare at least one target', 'repositoryTargets.targets');
  for (const [name, target] of Object.entries(entries)) { text(name, `repositoryTargets.targets.${name}`); validateTarget(target, `repositoryTargets.targets.${name}`); }
  return targets;
}

export function targetRequirementsSatisfied(targetValue, factsValue) {
  const target = validateTarget(targetValue, 'target');
  const facts = record(factsValue, 'machineFacts.values');
  const requirements = target.requires?.facts ?? [];
  return requirements.every((requirementValue) => {
    const requirement = validateFactRequirement(requirementValue, 'target.requires.facts');
    const actual = facts[requirement.name];
    if (typeof actual !== 'string') return false;
    return hasOwn(requirement, 'equals') ? actual === requirement.equals : /^\d+(?:\.\d+)*$/.test(actual) && compareNumericVersion(actual, requirement.atLeast) >= 0;
  });
}

export function validateCompositionSources(value) {
  const sources = record(value, 'sources');
  unknown(sources, new Set(['form', 'lockDigest', 'sources']), 'sources');
  if (sources.form !== sourcesForm) fail('schema_invalid', `must be ${sourcesForm}`, 'sources.form');
  digest(sources.lockDigest, 'sources.lockDigest');
  array(sources.sources, 'sources.sources');
  if (sources.sources.length === 0) fail('schema_invalid', 'must declare at least one source', 'sources.sources');
  const seen = new Set();
  sources.sources.forEach((item, index) => { const source = record(item, `sources.sources[${index}]`); unknown(source, new Set(['pickId', 'root']), `sources.sources[${index}]`); text(source.pickId, `sources.sources[${index}].pickId`); if (seen.has(source.pickId)) fail('duplicate_entry', `duplicate source ${source.pickId}`, `sources.sources[${index}].pickId`); seen.add(source.pickId); absolutePath(source.root, `sources.sources[${index}].root`); });
  return sources;
}

export function validateMachineFacts(value) {
  const facts = record(value, 'machineFacts');
  unknown(facts, new Set(['form', 'facts']), 'machineFacts');
  if (facts.form !== machineFactsForm) fail('schema_invalid', `must be ${machineFactsForm}`, 'machineFacts.form');
  array(facts.facts, 'machineFacts.facts');
  const seen = new Set();
  facts.facts.forEach((item, index) => { const fact = record(item, `machineFacts.facts[${index}]`); unknown(fact, new Set(['name', 'meaning', 'readAs']), `machineFacts.facts[${index}]`); text(fact.name, `machineFacts.facts[${index}].name`); text(fact.meaning, `machineFacts.facts[${index}].meaning`); if (!FACT_READ_AS.has(fact.readAs)) fail('schema_invalid', 'unknown fact value form', `machineFacts.facts[${index}].readAs`); if (seen.has(fact.name)) fail('duplicate_entry', `duplicate fact ${fact.name}`, `machineFacts.facts[${index}].name`); seen.add(fact.name); });
  return facts;
}

export function validateMachineFactValues(value) {
  const values = record(value, 'machineFactValues');
  unknown(values, new Set(['form', 'facts']), 'machineFactValues');
  if (values.form !== machineFactValuesForm) fail('schema_invalid', `must be ${machineFactValuesForm}`, 'machineFactValues.form');
  const facts = record(values.facts, 'machineFactValues.facts');
  if (Object.keys(facts).length === 0) fail('schema_invalid', 'must contain at least one fact', 'machineFactValues.facts');
  for (const [name, valueText] of Object.entries(facts)) { text(name, `machineFactValues.facts.${name}`); text(valueText, `machineFactValues.facts.${name}`); if (MACHINE_FACT_NAMES.size && !MACHINE_FACT_NAMES.has(name)) fail('schema_invalid', `unknown machine fact ${name}`, `machineFactValues.facts.${name}`); }
  return values;
}

export function validateVerifiedBundle(value) {
  const proof = record(value, 'verifiedBundle');
  unknown(proof, new Set(['form', 'bundleId', 'bundleDigest', 'lockDigest', 'manifestDigest', 'entrypoints']), 'verifiedBundle');
  if (proof.form !== verifiedBundleForm) fail('schema_invalid', `must be ${verifiedBundleForm}`, 'verifiedBundle.form');
  text(proof.bundleId, 'verifiedBundle.bundleId'); digest(proof.bundleDigest, 'verifiedBundle.bundleDigest'); digest(proof.lockDigest, 'verifiedBundle.lockDigest'); digest(proof.manifestDigest, 'verifiedBundle.manifestDigest');
  array(proof.entrypoints, 'verifiedBundle.entrypoints');
  const names = new Set();
  proof.entrypoints.forEach((value, index) => { const item = record(value, `verifiedBundle.entrypoints[${index}]`); unknown(item, new Set(['name', 'path', 'component']), `verifiedBundle.entrypoints[${index}]`); text(item.name, `verifiedBundle.entrypoints[${index}].name`); safePath(item.path, `verifiedBundle.entrypoints[${index}].path`); text(item.component, `verifiedBundle.entrypoints[${index}].component`); if (names.has(item.name)) fail('duplicate_entry', `duplicate entrypoint ${item.name}`, `verifiedBundle.entrypoints[${index}].name`); names.add(item.name); });
  return proof;
}
