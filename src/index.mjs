import { createHash } from 'node:crypto';

export const LOCK_SCHEMA = 'bitagent-composition/lock';
export const RESULT_SCHEMA = 'bitagent-composition/result';
export const SCHEMA_VERSION = 1;
export const OUTCOMES = Object.freeze(['passed', 'failed', 'not-run', 'broken']);
export const EVIDENCE_CLASSES = Object.freeze(['contract', 'implementation', 'performance', 'comparison', 'verification']);

const COMMIT = /^[0-9a-f]{40}$/i;
const DIGEST = /^[0-9a-f]{64}$/i;
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (message) => { throw new TypeError(message); };
const requireRecord = (value, name) => {
  if (!isRecord(value)) fail(`${name} must be an object`);
  return value;
};
const requireText = (value, name) => {
  if (typeof value !== 'string' || value.trim() === '') fail(`${name} must be a non-empty string`);
  return value;
};
const cloneWithoutDigest = (lock) => {
  const copy = { ...lock };
  delete copy.digest;
  return copy;
};

/** Returns a deterministic JSON representation for hashing a lock. */
export function canonicalJson(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('composition values must contain finite numbers');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  fail(`composition values cannot contain ${typeof value}`);
}

export function validatePick(value, name = 'pick') {
  const pick = requireRecord(value, name);
  requireText(pick.repository, `${name}.repository`);
  if (typeof pick.commit !== 'string' || !COMMIT.test(pick.commit)) {
    fail(`${name}.commit must be a full 40-character Git commit`);
  }
  if (hasOwn(pick, 'version')) requireText(pick.version, `${name}.version`);
  if (hasOwn(pick, 'artifact')) requireText(pick.artifact, `${name}.artifact`);
  return pick;
}

export function validateLock(value) {
  const lock = requireRecord(value, 'lock');
  if (lock.schema !== LOCK_SCHEMA) fail(`lock.schema must be ${LOCK_SCHEMA}`);
  if (lock.version !== SCHEMA_VERSION) fail(`lock.version must be ${SCHEMA_VERSION}`);
  requireText(lock.product, 'lock.product');
  const picks = requireRecord(lock.picks, 'lock.picks');
  for (const [name, pick] of Object.entries(picks)) validatePick(pick, `lock.picks.${name}`);
  if (hasOwn(lock, 'inputs')) requireRecord(lock.inputs, 'lock.inputs');
  if (hasOwn(lock, 'metadata')) requireRecord(lock.metadata, 'lock.metadata');
  if (hasOwn(lock, 'digest') && (typeof lock.digest !== 'string' || !DIGEST.test(lock.digest))) {
    fail('lock.digest must be a SHA-256 digest');
  }
  return lock;
}

export function createLock({ product, picks, inputs, metadata } = {}) {
  const lock = {
    schema: LOCK_SCHEMA,
    version: SCHEMA_VERSION,
    product,
    picks,
  };
  if (inputs !== undefined) lock.inputs = inputs;
  if (metadata !== undefined) lock.metadata = metadata;
  return validateLock(lock);
}

export function lockDigest(lock) {
  validateLock(lock);
  return createHash('sha256').update(canonicalJson(cloneWithoutDigest(lock))).digest('hex');
}

export function withLockDigest(lock) {
  const validated = validateLock(lock);
  return { ...cloneWithoutDigest(validated), digest: lockDigest(validated) };
}

export function resultKey(result) {
  validateResult(result);
  return `${result.case}\u0000${result.variant ?? ''}`;
}

export function validateResult(value) {
  const result = requireRecord(value, 'result');
  if (result.schema !== RESULT_SCHEMA) fail(`result.schema must be ${RESULT_SCHEMA}`);
  if (result.version !== SCHEMA_VERSION) fail(`result.version must be ${SCHEMA_VERSION}`);
  if (typeof result.lockDigest !== 'string' || !DIGEST.test(result.lockDigest)) fail('result.lockDigest must be a SHA-256 digest');
  requireText(result.case, 'result.case');
  if (hasOwn(result, 'variant')) requireText(result.variant, 'result.variant');
  if (!OUTCOMES.includes(result.outcome)) fail(`result.outcome must be one of ${OUTCOMES.join(', ')}`);
  if (!EVIDENCE_CLASSES.includes(result.evidence)) fail(`result.evidence must be one of ${EVIDENCE_CLASSES.join(', ')}`);
  if (hasOwn(result, 'details')) requireRecord(result.details, 'result.details');
  if (hasOwn(result, 'measured')) {
    const measured = requireRecord(result.measured, 'result.measured');
    for (const [name, number] of Object.entries(measured)) {
      if (typeof number !== 'number' || !Number.isFinite(number)) fail(`result.measured.${name} must be finite`);
    }
  }
  return result;
}

export function createResult({ lockDigest: digest, case: caseName, variant, outcome, evidence, details, measured } = {}) {
  const result = {
    schema: RESULT_SCHEMA,
    version: SCHEMA_VERSION,
    lockDigest: digest,
    case: caseName,
    outcome,
    evidence,
  };
  if (variant !== undefined) result.variant = variant;
  if (details !== undefined) result.details = details;
  if (measured !== undefined) result.measured = measured;
  return validateResult(result);
}

const expectedKey = (entry) => {
  if (typeof entry === 'string') {
    const slash = entry.indexOf('/');
    return slash < 0 ? `${entry}\u0000` : `${entry.slice(0, slash)}\u0000${entry.slice(slash + 1)}`;
  }
  if (isRecord(entry)) return `${requireText(entry.case, 'expectedCases.case')}\u0000${entry.variant ?? ''}`;
  fail('expectedCases entries must be strings or objects');
};

/** Validates results against one lock and optional exact case/variant expectations. */
export function verifyResults(lock, results, { expectedCases = [] } = {}) {
  const errors = [];
  let validatedLock;
  try {
    validatedLock = validateLock(lock);
  } catch (error) {
    return { ok: false, errors: [error.message], results: [] };
  }
  const digest = lockDigest(validatedLock);
  if (validatedLock.digest !== undefined && validatedLock.digest !== digest) errors.push('lock.digest does not match the canonical lock');
  if (!Array.isArray(results)) errors.push('results must be an array');
  const validResults = [];
  const seen = new Set();
  for (const [index, result] of (Array.isArray(results) ? results : []).entries()) {
    try {
      validateResult(result);
      if (result.lockDigest !== digest) errors.push(`results[${index}] belongs to ${result.lockDigest}, expected ${digest}`);
      const key = resultKey(result);
      if (seen.has(key)) errors.push(`duplicate result for ${result.case}${result.variant ? `/${result.variant}` : ''}`);
      seen.add(key);
      validResults.push(result);
    } catch (error) {
      errors.push(`results[${index}]: ${error.message}`);
    }
  }
  const expected = new Set(expectedCases.map(expectedKey));
  for (const key of expected) if (!seen.has(key)) {
    const [caseName, variant] = key.split('\u0000');
    errors.push(`missing result for ${caseName}${variant ? `/${variant}` : ''}`);
  }
  return { ok: errors.length === 0, errors, results: validResults, lockDigest: digest };
}

export function parseJson(text, name = 'JSON') {
  try { return JSON.parse(text); } catch (error) { throw new TypeError(`${name} is invalid JSON: ${error.message}`); }
}

/** Runs one generic provider instance and guarantees that its close hook runs. */
export async function runWithProvider(provider, input, use) {
  if (typeof provider !== 'function') throw new TypeError('provider must be a function');
  if (typeof use !== 'function') throw new TypeError('use must be a function');
  const instance = await provider(input);
  if (instance === null || typeof instance !== 'object' || typeof instance.close !== 'function') {
    throw new TypeError('provider returned no runtime instance with close()');
  }
  try {
    return await use(instance);
  } finally {
    await instance.close();
  }
}
