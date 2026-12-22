import { DataPackError } from '../core/registry.mjs';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (message) => { throw new DataPackError('manifest_invalid', message); };

function text(value, field) {
  if (typeof value !== 'string' || value.trim() === '') fail(`${field} must be a non-empty string`);
  return value;
}

/** Normalize the ordered, data-only execution steps recorded by a v2 manifest. */
export function normalizeBundleSteps(value = [], { knownKinds = undefined } = {}) {
  if (!Array.isArray(value)) fail('manifest.steps must be an array');
  const names = new Set();
  const normalized = value.map((step, index) => {
    if (!isRecord(step)) fail(`manifest.steps[${index}] must be an object`);
    for (const key of Object.keys(step)) if (!['name', 'kind'].includes(key)) fail(`manifest.steps[${index}] has unknown field ${key}`);
    const name = text(step.name, `manifest.steps[${index}].name`);
    const kind = text(step.kind, `manifest.steps[${index}].kind`);
    if (names.has(name)) fail(`manifest.steps contains duplicate name ${name}`);
    names.add(name);
    if (knownKinds !== undefined && !knownKinds.has(kind)) throw new DataPackError('kind_unknown', `manifest step ${name} uses unregistered kind ${kind}`);
    return Object.freeze({ name, kind });
  });
  return Object.freeze(normalized);
}

