import assert from 'node:assert/strict';
import test from 'node:test';
import {
  artifactReference,
  createRepositoryBundleCodec,
  createRepositoryBundleProvider,
  repositoryArtifactKind,
  repositoryProviderBundleKind,
  repositoryBundleContract,
  repositoryComponentKind,
  repositoryLockKind,
  repositoryManifestKind,
  repositoryPickKind,
} from '../src/codecs/repository-bundle-provider.mjs';
import { validateDataPackContract } from '../src/data/model.mjs';
import { BundleRegistry } from '../src/providers/bundle-registry.mjs';
import { DataPackRegistry } from '../src/core/registry.mjs';

const pack = (kind, facts = [], slots = {}) => ({ kind, facts, slots });
const services = () => ({
  git: { worktreeRoot() {}, head() {}, trackedFiles() {}, hasDirtyWorktree() {} },
  workspaces: { create() {} },
  commands: { run() {} },
  archives: { write() {}, read() {}, verify() {} },
  artifacts: { put() {}, resolve() {} },
});

const registerReferenceKinds = (registry) => {
  const identity = { compose: async (node) => node, decompose: async (node) => node };
  for (const kind of [repositoryArtifactKind, repositoryManifestKind, repositoryComponentKind]) registry.register(kind, identity);
};

test('repository provider codec returns a recursive materialized pack with an artifact reference', async () => {
  const capabilitySet = services();
  const provider = createRepositoryBundleProvider(capabilitySet, {
    async compose({ node, services: received, meta }) {
      assert.equal(received, capabilitySet);
      assert.equal(meta.operation, 'compose');
      return {
        facts: [['status', 'succeeded']],
        manifest: pack(repositoryManifestKind, [['digest', 'sha256:manifest']]),
        archive: artifactReference({ uri: 'file:///bundle.zip', digest: 'sha256:archive', size: 12, manifestDigest: 'sha256:manifest' }),
        components: [pack('bitspark.repository.component/1', [['id', 'compiler']])],
      };
    },
    async decompose() {
      return { facts: [['status', 'logical']], slots: {} };
    },
  });
  const codec = createRepositoryBundleCodec(provider);
  const logical = pack(repositoryProviderBundleKind, [['compositionId', 'example']], { lock: [pack(repositoryLockKind)], picks: [pack(repositoryPickKind, [['id', 'compiler']])] });
  const materialized = await codec.compose(logical, { context: () => ({}) }, { operation: 'compose', path: ['root'], signal: new AbortController().signal });
  assert.equal(materialized.kind, repositoryProviderBundleKind);
  assert.deepEqual(materialized.facts, [['status', 'succeeded']]);
  assert.equal(materialized.slots.archive[0].kind, repositoryArtifactKind);
  assert.equal(materialized.slots.manifest[0].kind, repositoryManifestKind);
  assert.equal(materialized.slots.components[0].facts[0][1], 'compiler');
});

test('repository provider adapter keeps capabilities replaceable and extracts archive references on decompose', async () => {
  const capabilitySet = services();
  capabilitySet.git.id = 'git';
  capabilitySet.workspaces.id = 'workspace';
  capabilitySet.commands.id = 'commands';
  capabilitySet.archives.id = 'archives';
  capabilitySet.artifacts.id = 'artifacts';
  let seen;
  const provider = createRepositoryBundleProvider(capabilitySet, {
    compose: async () => ({ facts: [], archive: artifactReference({ uri: 'memory://bundle', digest: 'sha256:a', size: 1 }), manifest: pack(repositoryManifestKind) }),
    decompose: async (input) => { seen = input; return { facts: [['recovered', true]], slots: {} }; },
  });
  const codec = createRepositoryBundleCodec(provider);
  const archive = artifactReference({ uri: 'memory://bundle', digest: 'sha256:a', size: 1 });
  const result = await codec.decompose(pack(repositoryProviderBundleKind, [], { archive: [archive] }), { context: () => ({}) }, { operation: 'decompose', path: ['archive'], signal: new AbortController().signal });
  assert.equal(seen.archive.kind, repositoryArtifactKind);
  assert.equal(seen.meta.operation, 'decompose');
  assert.deepEqual(result.facts, [['recovered', true]]);
});

test('repository provider service factories resolve per operation and can register cleanup', async () => {
  const capabilitySet = services();
  const seen = [];
  const provider = createRepositoryBundleProvider((context, meta) => {
    assert.equal(meta.operation, 'compose');
    assert.equal(context.signal instanceof AbortSignal, true);
    assert.equal(typeof context.acquire, 'function');
    assert.equal(typeof context.defer, 'function');
    context.defer(() => seen.push('cleanup'));
    return capabilitySet;
  }, {
    compose: async () => ({ facts: [], archive: artifactReference({ uri: 'memory://bundle', digest: 'sha256:a', size: 1 }), manifest: pack(repositoryManifestKind) }),
    decompose: async () => ({ facts: [], slots: {} }),
  });
  const registry = new BundleRegistry();
  try {
    const leaf = { compose: async (node) => node };
    registry.register(repositoryLockKind, leaf);
    registry.register(repositoryPickKind, leaf);
    registerReferenceKinds(registry);
    registry.register(repositoryProviderBundleKind, createRepositoryBundleCodec(provider), repositoryBundleContract);
    await registry.compose(pack(repositoryProviderBundleKind, [], {
      lock: [pack(repositoryLockKind)],
      picks: [pack(repositoryPickKind, [['id', 'compiler']])],
    }));
    assert.deepEqual(seen, ['cleanup']);
  } finally {
    registry.close();
  }
});

test('repository provider rejects incomplete capability sets', () => {
  assert.throws(() => createRepositoryBundleProvider({ git: {} }, { compose() {}, decompose() {} }), /service git\.worktreeRoot is required/);
});

test('repository provider decompose requires one archive artifact', async () => {
  const provider = createRepositoryBundleProvider(services(), {
    compose: async () => ({ facts: [], manifest: pack(repositoryManifestKind), archive: artifactReference({ uri: 'memory://bundle', digest: 'sha256:a', size: 1 }) }),
    decompose: async () => ({ facts: [], slots: {} }),
  });
  const codec = createRepositoryBundleCodec(provider);
  await assert.rejects(() => codec.decompose(pack(repositoryProviderBundleKind), { context: () => ({}) }), /archive slot must contain exactly one artifact/);
});

test('repository provider requires explicit result facts and slots', async () => {
  const provider = createRepositoryBundleProvider(services(), {
    compose: async () => ({ manifest: pack(repositoryManifestKind), archive: artifactReference({ uri: 'memory://bundle', digest: 'sha256:a', size: 1 }) }),
    decompose: async () => ({ facts: [] }),
  });
  const codec = createRepositoryBundleCodec(provider);
  await assert.rejects(() => codec.compose(pack(repositoryProviderBundleKind), { context: () => ({}) }), /result requires facts/);
  const valid = pack(repositoryProviderBundleKind, [], { archive: [artifactReference({ uri: 'memory://bundle', digest: 'sha256:a', size: 1 })] });
  await assert.rejects(() => codec.decompose(valid, { context: () => ({}) }), /result requires slots/);
});

test('artifact references validate their transport identity', () => {
  assert.throws(() => artifactReference({ uri: '', digest: 'sha256:a', size: 1 }), /uri/);
  assert.throws(() => artifactReference({ uri: 'memory://a', digest: 'sha256:a', size: -1 }), /size/);
  assert.throws(() => artifactReference({ uri: 'memory://a', digest: 'sha256:a', size: 1, extra: true }), /unknown field extra/);
  const ref = artifactReference({ uri: 'memory://a', digest: 'sha256:a', size: 0 });
  assert.equal(ref.kind, repositoryArtifactKind);
  assert.deepEqual(ref.slots, {});
  assert.equal(Object.isFrozen(ref.facts[0]), true);
});

test('repository provider contract declares transformed materialized slots', () => {
  const contract = validateDataPackContract(repositoryBundleContract);
  assert.equal(contract.kind, repositoryProviderBundleKind);
  assert.equal(contract.materializedSlots, 'transform');
  assert.equal(contract.logical.ports.lock.max, 1);
  assert.equal(contract.materialized.ports.archive.max, 1);
});

test('repository provider codec composes through the registry with transformed slots', async () => {
  let seenNode;
  let seenDecomposeNode;
  const provider = createRepositoryBundleProvider(services(), {
    compose: async ({ node }) => {
      seenNode = node;
      return {
        facts: [['status', 'succeeded']],
        manifest: pack(repositoryManifestKind),
        archive: artifactReference({ uri: 'memory://bundle', digest: 'sha256:a', size: 1 }),
      };
    },
    decompose: async ({ node }) => { seenDecomposeNode = node; return { facts: [], slots: { lock: [pack(repositoryLockKind)], picks: [pack(repositoryPickKind, [['id', 'compiler']])] } }; },
  });
  const registry = new BundleRegistry();
  try {
    const leaf = { compose: async (node) => node };
    registry.register(repositoryLockKind, leaf);
    registry.register(repositoryPickKind, leaf);
    registerReferenceKinds(registry);
    registry.register(repositoryProviderBundleKind, createRepositoryBundleCodec(provider), repositoryBundleContract);
    const result = await registry.compose(pack(repositoryProviderBundleKind, [], {
      lock: [pack(repositoryLockKind)],
      picks: [pack(repositoryPickKind, [['id', 'compiler']])],
    }));
    assert.equal(result.kind, repositoryProviderBundleKind);
    assert.equal(seenNode.slots.lock.length, 1);
    assert.equal(seenNode.slots.picks[0].kind, repositoryPickKind);
    assert.equal(result.facts[0][1], 'succeeded');
    await registry.decompose(result);
    assert.equal(seenDecomposeNode.slots.archive[0].kind, repositoryArtifactKind);
  } finally {
    registry.close();
  }
});

test('repository provider codec also satisfies the data-only registry SPI', async () => {
  const provider = createRepositoryBundleProvider(services(), {
    compose: async () => ({
      facts: [['status', 'succeeded']],
      manifest: pack(repositoryManifestKind),
      archive: artifactReference({ uri: 'memory://bundle', digest: 'sha256:a', size: 1 }),
    }),
    decompose: async () => ({ facts: [], slots: { lock: [pack(repositoryLockKind)], picks: [pack(repositoryPickKind, [['id', 'compiler']])] } }),
  });
  const registry = new DataPackRegistry();
  const leafContract = (kind) => ({ form: 'bitspark.bundle-kind-contract/1', kind, logical: { ports: {}, unknownPorts: 'reject' }, materialized: { ports: {}, unknownPorts: 'reject' } });
  const leaf = {
    createComposeContext: () => undefined,
    compose: async (node) => node,
    createDecomposeContext: () => undefined,
    decompose: async (node) => node,
  };
  for (const kind of [repositoryLockKind, repositoryPickKind, repositoryManifestKind, repositoryArtifactKind]) registry.register(kind, leaf, leafContract(kind));
  registry.register(repositoryProviderBundleKind, createRepositoryBundleCodec(provider), repositoryBundleContract);
  const logical = pack(repositoryProviderBundleKind, [], { lock: [pack(repositoryLockKind)], picks: [pack(repositoryPickKind, [['id', 'compiler']])] });
  const materialized = await registry.compose(logical);
  assert.equal(materialized.slots.archive[0].kind, repositoryArtifactKind);
  assert.deepEqual(await registry.decompose(materialized), logical);
  registry.close();
});

