import { createHash } from 'node:crypto';
import { fail } from '../errors.mjs';
import { canonicalJson } from '../json.mjs';
import { array, compareCodeUnits, hasOwn, isRecord, record, text, integer, unknown, uniqueStrings } from '../validation.mjs';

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
