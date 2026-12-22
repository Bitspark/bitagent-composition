import assert from 'node:assert/strict';
import test from 'node:test';
import { createRepositoryRegistryV2, repositoryV2Kinds } from '../src/providers/repository/v2.mjs';
import { artifactReference, repositoryArtifactKind, repositoryBundleKind, repositoryManifestKind } from '../src/codecs/repository-bundle-provider.mjs';

const digest = `sha256:${'d'.repeat(64)}`;
const pack = (kind, facts = [], slots = {}) => ({ kind, facts, slots });
const declaration = (kind, facts = [], slots = {}) => ({ form: 'bitspark.bundle-declaration/2', kind, facts, slots });

test('repository provider is exposed through the v2 registered-kind boundary', async () => {
  const provider = {
    compose: async ({ node }) => ({
      facts: [['status', 'succeeded']],
      manifest: pack(repositoryManifestKind, [['id', 'manifest']]),
      archive: artifactReference({ uri: 'memory://archive', digest, size: 1 }),
      components: [],
      seenKinds: [node.kind],
    }),
    decompose: async () => ({ facts: [['id', 'root']], slots: { lock: [pack('bitspark.lock/1', [['id', 'lock']])], picks: [pack('bitspark.pick/1', [['id', 'pick']])] } }),
  };
  const registry = createRepositoryRegistryV2({ provider, implementationDigest: digest });
  assert.equal(repositoryV2Kinds.length, 5);
  const input = declaration(repositoryBundleKind, [['id', 'root']], {
    lock: [declaration('bitspark.lock/1', [['id', 'lock']])],
    picks: [declaration('bitspark.pick/1', [['id', 'pick']])],
  });
  const output = await registry.compose(input);
  assert.equal(output.form, 'bitspark.bundle-materialized/2');
  assert.equal(output.slots.manifest[0].kind, repositoryManifestKind);
  assert.equal(output.slots.archive[0].kind, repositoryArtifactKind);
  assert.deepEqual((await registry.decompose(output)).kind, repositoryBundleKind);
  registry.close();
});
