import { createHash } from 'node:crypto';
import { RegisteredDataPackRegistry, bundleKindRegistrationV2Form } from '../../v2/registry.mjs';
import { createRepositoryBundleCodec, repositoryArtifactKind, repositoryBundleContract, repositoryProviderBundleKind, repositoryComponentKind, repositoryLockKind, repositoryManifestKind, repositoryPickKind } from '../../codecs/repository-bundle-provider.mjs';
import { repositoryReaderKind } from './reader.mjs';
import { createRepositoryReaderCodec, repositoryReaderContract } from '../../codecs/repository-reader.mjs';
export { createShippedRepositoryProvider } from './shipped-v2.mjs';

const digest = (value) => `sha256:${createHash('sha256').update(value, 'utf8').digest('hex')}`;
const kinds = Object.freeze([repositoryLockKind, repositoryPickKind, repositoryArtifactKind, repositoryManifestKind, repositoryComponentKind]);
const opaqueContract = (kind) => ({ form: 'bitspark.bundle-kind-contract/1', kind, logical: { ports: {}, unknownPorts: 'allow' }, materialized: { ports: {}, unknownPorts: 'allow' } });
const opaqueCodec = Object.freeze({
  createComposeContext: () => undefined,
  compose: (node) => ({ kind: node.kind, facts: node.facts, slots: node.slots }),
  createDecomposeContext: () => undefined,
  decompose: (node) => ({ kind: node.kind, facts: node.facts, slots: node.slots }),
});

function registration(kind, implementationDigest = digest(`bitspark.repository.v2:${kind}`)) {
  return { form: bundleKindRegistrationV2Form, name: kind, version: '2.0.0', digest: implementationDigest, contract: { name: 'bitspark.bundle-kind-contract', version: '1.0.0' }, capabilities: [] };
}

/** Create the v2 repository provider registry with all provider-owned child kinds explicit. */
export function createRepositoryRegistryV2({ provider, implementationDigest, options = {} } = {}) {
  if (provider === null || typeof provider !== 'object' || typeof provider.compose !== 'function' || typeof provider.decompose !== 'function') throw new TypeError('provider must supply compose and decompose');
  if (typeof implementationDigest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(implementationDigest)) throw new TypeError('implementationDigest must be a sha256 digest');
  const registry = new RegisteredDataPackRegistry(options);
  for (const kind of kinds) registry.register(registration(kind), opaqueCodec, opaqueContract(kind));
  registry.register(registration(repositoryReaderKind), createRepositoryReaderCodec(), repositoryReaderContract());
  registry.register(registration(repositoryProviderBundleKind, implementationDigest), createRepositoryBundleCodec(provider), repositoryBundleContract);
  return registry;
}

export const repositoryV2Kinds = kinds;
export const repositoryV2Registration = registration(repositoryProviderBundleKind);
