import { capability } from '../../core/registry.mjs';

/**
 * Operation-scoped authority for reading a declared repository revision.
 *
 * The registry binds this token for one operation. Repository codecs consume
 * the token and never select Git, a checkout path, or a network client on
 * their own. A consumer can bind another reader implementation to the same
 * token without changing the registered kind.
 */
export const repositoryReaderCapability = capability('repository.reader');
export const repositoryReaderKind = 'bitspark.repository.reader/2';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, name) => {
  if (typeof value !== 'string' || value.length === 0) throw new TypeError(`${name} must be a non-empty string`);
  return value;
};

/** Validate a consumer-supplied repository reader binding. */
export function validateRepositoryReader(value) {
  if (!isRecord(value) || typeof value.read !== 'function') throw new TypeError('repository reader must provide read(request)');
  return value;
}

/**
 * Normalize source identity facts into a reader request. The commit is kept
 * as an opaque revision string because a consumer may use a non-Git source
 * authority while retaining repository-at-revision semantics.
 */
export function repositoryReadRequest(facts, signal) {
  if (!Array.isArray(facts)) throw new TypeError('repository reader facts must be an array');
  const values = new Map();
  for (const fact of facts) {
    if (!Array.isArray(fact) || fact.length !== 2 || typeof fact[0] !== 'string') throw new TypeError('repository reader facts must contain [name, value] tuples');
    if (values.has(fact[0])) throw new TypeError(`duplicate repository reader fact ${fact[0]}`);
    values.set(fact[0], fact[1]);
  }
  const repository = text(values.get('repository'), 'repository reader repository fact');
  const commit = text(values.get('commit'), 'repository reader commit fact');
  const subdirectory = values.get('subdirectory');
  if (subdirectory !== undefined) text(subdirectory, 'repository reader subdirectory fact');
  if (!(signal instanceof AbortSignal)) throw new TypeError('repository reader requires an operation signal');
  return Object.freeze({ repository, commit, ...(subdirectory === undefined ? {} : { subdirectory }), signal });
}
