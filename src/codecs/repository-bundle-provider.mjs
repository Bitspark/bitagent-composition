/**
 * Capability-oriented boundary for repository bundle composition.
 *
 * This module contains no Git, process, ZIP, or filesystem policy. A
 * repository-owned provider supplies those capabilities. The generic registry
 * invokes this codec and owns recursive traversal and operation lifetime.
 */

export const repositoryBundleKind = 'bitspark.repository.bundle/1';
export const repositoryLockKind = 'bitspark.lock/1';
export const repositoryPickKind = 'bitspark.pick/1';
export const repositoryArtifactKind = 'bitspark.artifact.ref/1';
export const repositoryManifestKind = 'bitspark.repository.manifest/1';
export const repositoryComponentKind = 'bitspark.repository.component/1';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (message) => { throw new TypeError(message); };
const text = (value, name) => {
  if (typeof value !== 'string' || value.length === 0) fail(`${name} must be a non-empty string`);
  return value;
};
const nonNegativeInteger = (value, name) => {
  if (!Number.isSafeInteger(value) || value < 0) fail(`${name} must be a non-negative safe integer`);
  return value;
};
const facts = (value, name) => {
  if (!Array.isArray(value)) fail(`${name} must be an array of [name, value] tuples`);
  const names = new Set();
  return value.map((fact, index) => {
    if (!Array.isArray(fact) || fact.length !== 2 || typeof fact[0] !== 'string' || fact[0].length === 0 || names.has(fact[0])) fail(`${name}[${index}] must be a unique [name, value] tuple`);
    names.add(fact[0]);
    return Object.freeze([fact[0], fact[1]]);
  });
};
const pack = (value, name) => {
  if (!isRecord(value) || typeof value.kind !== 'string' || !Array.isArray(value.facts) || !isRecord(value.slots)) fail(`${name} must be a recursive pack`);
  return Object.freeze({ kind: value.kind, facts: Object.freeze(facts(value.facts, `${name}.facts`)), slots: Object.freeze(value.slots) });
};

/** Construct the serializable artifact reference returned by a provider. */
export function artifactReference(input = {}) {
  if (!isRecord(input)) fail('artifact reference must be an object');
  for (const key of Object.keys(input)) if (!['uri', 'digest', 'size', 'mediaType', 'manifestDigest'].includes(key)) fail(`artifact reference has unknown field ${key}`);
  const { uri, digest, size, mediaType = 'application/zip', manifestDigest = undefined } = input;
  text(uri, 'artifact uri');
  text(digest, 'artifact digest');
  nonNegativeInteger(size, 'artifact size');
  text(mediaType, 'artifact mediaType');
  const artifactFacts = [['digest', digest], ['mediaType', mediaType], ['size', size], ['uri', uri]];
  if (manifestDigest !== undefined) artifactFacts.push(['manifestDigest', text(manifestDigest, 'artifact manifestDigest')]);
  return Object.freeze({ kind: repositoryArtifactKind, facts: Object.freeze(facts(artifactFacts, 'artifact facts')), slots: Object.freeze({}) });
}

function artifactFromSlots(slots) {
  const entries = slots?.archive;
  if (!Array.isArray(entries) || entries.length !== 1) return undefined;
  const candidate = entries[0];
  if (candidate?.kind !== repositoryArtifactKind) fail('repository bundle archive slot must contain one artifact reference');
  return pack(candidate, 'archive slot');
}

function resultPack(node, result) {
  if (!isRecord(result)) fail('repository provider compose result must be an object');
  if (result.manifest === undefined || result.archive === undefined) fail('repository provider compose result requires manifest and archive');
  if (!Object.hasOwn(result, 'facts')) fail('repository provider compose result requires facts');
  const outputFacts = facts(result.facts, 'repository provider result.facts');
  const slots = {};
  const manifest = pack(result.manifest, 'repository provider manifest');
  if (manifest.kind !== repositoryManifestKind) fail(`repository provider manifest must have kind ${repositoryManifestKind}`);
  const archive = pack(result.archive, 'repository provider archive');
  if (archive.kind !== repositoryArtifactKind) fail(`repository provider archive must have kind ${repositoryArtifactKind}`);
  slots.manifest = [manifest];
  slots.archive = [archive];
  if (result.components !== undefined) {
    if (!Array.isArray(result.components)) fail('repository provider result.components must be an array');
    slots.components = result.components.map((component, index) => {
      const value = pack(component, `repository provider component ${index}`);
      if (value.kind !== repositoryComponentKind) fail(`repository provider component must have kind ${repositoryComponentKind}`);
      return value;
    });
  }
  return Object.freeze({ kind: node.kind, facts: Object.freeze(outputFacts), slots: Object.freeze(slots) });
}

function contextValue(context) {
  if (context === undefined || context === null) return undefined;
  if (typeof context.context === 'function') return context.context();
  return context;
}

function validateServices(services) {
  if (!isRecord(services)) fail('repository provider services must be an object');
  const requiredCapabilities = {
    git: ['worktreeRoot', 'head', 'trackedFiles', 'hasDirtyWorktree'],
    workspaces: ['create'],
    commands: ['run'],
    archives: ['write', 'read', 'verify'],
    artifacts: ['put', 'resolve'],
  };
  for (const [name, methods] of Object.entries(requiredCapabilities)) {
    if (!isRecord(services[name])) fail(`repository provider service ${name} is required`);
    for (const method of methods) if (typeof services[name][method] !== 'function') fail(`repository provider service ${name}.${method} is required`);
  }
  return services;
}

/** Adapt a caller-owned provider to the generic DataPack codec SPI. */
export function createRepositoryBundleCodec(provider) {
  if (!isRecord(provider) || typeof provider.compose !== 'function' || typeof provider.decompose !== 'function') fail('repository provider must supply compose and decompose');
  return Object.freeze({
    createComposeContext(context) {
      return context;
    },
    createDecomposeContext(context) {
      return context;
    },
    async compose(node, context, meta = undefined) {
      return resultPack(node, await provider.compose({ node, output: contextValue(context), context, meta }));
    },
    async decompose(node, context, meta = undefined) {
      const archive = artifactFromSlots(node.slots);
      if (archive === undefined) fail('repository bundle archive slot must contain exactly one artifact reference');
      const result = await provider.decompose({ node, archive, input: contextValue(context), context, meta });
      if (!isRecord(result)) fail('repository provider decompose result must be an object');
      if (!Object.hasOwn(result, 'facts')) fail('repository provider decompose result requires facts');
      if (!Object.hasOwn(result, 'slots')) fail('repository provider decompose result requires slots');
      const outputSlots = result.slots;
      if (!isRecord(outputSlots)) fail('repository provider decompose result.slots must be an object');
      return Object.freeze({ kind: node.kind, facts: Object.freeze(facts(result.facts, 'repository provider decompose facts')), slots: Object.freeze(outputSlots) });
    },
  });
}

/** Create a provider adapter with explicit, replaceable service capabilities. */
export function createRepositoryBundleProvider(services, implementation) {
  const serviceFactory = typeof services === 'function' ? services : undefined;
  const fixedServices = serviceFactory === undefined ? validateServices(services) : undefined;
  if (!isRecord(implementation) || typeof implementation.compose !== 'function' || typeof implementation.decompose !== 'function') fail('repository provider implementation must supply compose and decompose');
  const resolveServices = async (input) => {
    if (serviceFactory !== undefined && (input?.context === undefined || typeof input.context.acquire !== 'function' || typeof input.context.defer !== 'function' || !(input.context.signal instanceof AbortSignal))) {
      fail('repository provider context must expose operation-scoped signal, acquire, and defer methods');
    }
    const resolved = serviceFactory === undefined
      ? fixedServices
      : await serviceFactory(input.context, input.meta);
    return validateServices(resolved);
  };
  return Object.freeze({
    ...(fixedServices === undefined ? {} : { services: Object.freeze({ ...fixedServices }) }),
    compose: async (input) => implementation.compose(Object.freeze({ ...input, services: await resolveServices(input) })),
    decompose: async (input) => implementation.decompose(Object.freeze({ ...input, services: await resolveServices(input) })),
  });
}

/** Declarative phase contracts for the repository provider's pack shape. */
export const repositoryBundleContract = Object.freeze({
  form: 'bitspark.bundle-kind-contract/1',
  kind: repositoryBundleKind,
  materializedSlots: 'transform',
  logical: Object.freeze({
    ports: Object.freeze({
      lock: Object.freeze({ min: 1, max: 1, ordering: 'ordered', expectedKinds: [repositoryLockKind] }),
      picks: Object.freeze({ min: 1, max: 'many', ordering: 'set', expectedKinds: [repositoryPickKind], identity: { kind: 'fact', name: 'id', normalize: 'string' } }),
    }),
    unknownPorts: 'reject',
  }),
  materialized: Object.freeze({
    ports: Object.freeze({
      manifest: Object.freeze({ min: 1, max: 1, ordering: 'ordered', expectedKinds: [repositoryManifestKind] }),
      archive: Object.freeze({ min: 1, max: 1, ordering: 'ordered', expectedKinds: [repositoryArtifactKind] }),
      components: Object.freeze({ min: 0, max: 'many', ordering: 'set', identity: { kind: 'fact', name: 'id', normalize: 'string' } }),
    }),
    unknownPorts: 'reject',
  }),
});
