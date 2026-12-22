import { repositoryReadRequest, repositoryReaderCapability, repositoryReaderKind, validateRepositoryReader } from '../providers/repository/reader.mjs';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, name) => {
  if (typeof value !== 'string' || value.length === 0) throw new TypeError(`${name} must be a non-empty string`);
  return value;
};
const contractFor = (kind) => Object.freeze({
  form: 'bitspark.bundle-kind-contract/1',
  kind,
  materializedSlots: 'transform',
  logical: Object.freeze({ ports: Object.freeze({}), unknownPorts: 'allow' }),
  materialized: Object.freeze({ ports: Object.freeze({}), unknownPorts: 'allow' }),
});

function factMap(facts) {
  const values = new Map();
  for (const fact of facts) {
    if (!Array.isArray(fact) || fact.length !== 2 || typeof fact[0] !== 'string' || values.has(fact[0])) throw new TypeError('repository reader output facts must contain unique [name, value] tuples');
    values.set(fact[0], fact[1]);
  }
  return values;
}
function outputPack(node, request, result) {
  if (!isRecord(result) || !Array.isArray(result.facts) || !isRecord(result.slots)) throw new TypeError('repository reader result must contain facts and slots');
  const values = factMap(result.facts);
  for (const [name, value] of [['repository', request.repository], ['commit', request.commit], ...(request.subdirectory === undefined ? [] : [['subdirectory', request.subdirectory]])]) {
    if (values.has(name) && values.get(name) !== value) throw new TypeError(`repository reader result changed ${name}`);
    if (!values.has(name)) values.set(name, value);
  }
  const facts = [...values.entries()].map(([name, value]) => [name, value]);
  return { kind: node.kind, facts, slots: result.slots };
}

/**
 * Create a registered kind whose repository authority is supplied by the
 * registry's capability binding. The codec has no Git or filesystem import.
 */
export function createRepositoryReaderCodec({ capability = repositoryReaderCapability } = {}) {
  if (!isRecord(capability) || typeof capability.id !== 'symbol' || typeof capability.name !== 'string') throw new TypeError('repository reader capability must be a capability token');
  return Object.freeze({
    createComposeContext(scope) {
      return Object.freeze({ reader: validateRepositoryReader(scope.acquire(capability)) });
    },
    async compose(node, context, meta) {
      if (!isRecord(context) || !context.reader) throw new TypeError('repository reader codec requires a reader context');
      const request = repositoryReadRequest(node.facts, meta?.signal);
      const result = await context.reader.read(request);
      return outputPack(node, request, result);
    },
    createDecomposeContext() { return undefined; },
    decompose(node) { return { kind: node.kind, facts: node.facts, slots: node.slots }; },
  });
}

/** The default contract for a reader kind. */
export function repositoryReaderContract(kind = repositoryReaderKind) {
  text(kind, 'repository reader kind');
  return contractFor(kind);
}

export { repositoryReaderCapability, repositoryReaderKind };

