import { DataPackError } from '../core/registry.mjs';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (message) => { throw new DataPackError('manifest_invalid', message); };

function text(value, field) {
  if (typeof value !== 'string' || value.trim() === '') fail(`${field} must be a non-empty string`);
  return value;
}

const credentialStates = new Set(['used', 'not-used', 'unknown']);

function normalizeEvidence(step, index) {
  const field = `manifest.steps[${index}]`;
  const value = step.evidence === undefined ? {} : step.evidence;
  if (!isRecord(value)) fail(`${field}.evidence must be an object`);
  for (const key of Object.keys(value)) if (!['credential', 'addresses'].includes(key)) fail(`${field}.evidence has unknown field ${key}`);
  const credential = value.credential === undefined ? 'unknown' : value.credential;
  if (!credentialStates.has(credential)) fail(`${field}.evidence.credential must be used, not-used, or unknown`);
  const addressInfo = value.addresses === undefined ? { status: 'unknown', values: [] } : value.addresses;
  if (!isRecord(addressInfo) || !['known', 'unknown'].includes(addressInfo.status) || !Array.isArray(addressInfo.values)) fail(`${field}.evidence.addresses must contain status and values`);
  const addresses = [...new Set(addressInfo.values.map((raw, addressIndex) => {
      const address = text(raw, `${field}.evidence.addresses.values[${addressIndex}]`);
      if (/[\u0000-\u001f]/u.test(address)) fail(`${field}.addresses[${addressIndex}] contains control characters`);
      return address;
    }))].sort();
  if (addressInfo.status === 'unknown' && addresses.length > 0) fail(`${field}.evidence.addresses.values must be empty when status is unknown`);
  return Object.freeze({ credential, addresses: Object.freeze({ status: addressInfo.status, values: Object.freeze(addresses) }) });
}

/** Normalize the ordered, data-only execution steps recorded by a v2 manifest. */
export function normalizeBundleSteps(value = [], { knownKinds = undefined } = {}) {
  if (!Array.isArray(value)) fail('manifest.steps must be an array');
  const names = new Set();
  const normalized = value.map((step, index) => {
    if (!isRecord(step)) fail(`manifest.steps[${index}] must be an object`);
    for (const key of Object.keys(step)) if (!['name', 'kind', 'evidence'].includes(key)) fail(`manifest.steps[${index}] has unknown field ${key}`);
    const name = text(step.name, `manifest.steps[${index}].name`);
    const kind = text(step.kind, `manifest.steps[${index}].kind`);
    if (names.has(name)) fail(`manifest.steps contains duplicate name ${name}`);
    names.add(name);
    if (knownKinds !== undefined && !knownKinds.has(kind)) throw new DataPackError('kind_unknown', `manifest step ${name} uses unregistered kind ${kind}`);
    const evidence = normalizeEvidence(step, index);
    return Object.freeze({ name, kind, evidence });
  });
  return Object.freeze(normalized);
}

