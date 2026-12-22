import { createHash } from 'node:crypto';
import { RegisteredDataPackRegistry, bundleKindRegistrationV2Form } from '../../v2/registry.mjs';
import { createRepositoryBundleCodec, repositoryArtifactKind, repositoryBundleContract, repositoryProviderBundleKind, repositoryComponentKind, repositoryLockKind, repositoryManifestKind, repositoryPickKind } from '../../codecs/repository-bundle-provider.mjs';
import { composeBundle, verifyArchiveFile } from '../repository-composition.mjs';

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
  registry.register(registration(repositoryProviderBundleKind, implementationDigest), createRepositoryBundleCodec(provider), repositoryBundleContract);
  return registry;
}

export const repositoryV2Kinds = kinds;
export const repositoryV2Registration = registration(repositoryProviderBundleKind);

const pack = (kind, facts = [], slots = {}) => Object.freeze({ kind, facts: Object.freeze(facts.map(([name, value]) => Object.freeze([name, value]))), slots: Object.freeze(slots) });

/** Use the shipped v1 repository toolchain through the registered v2 provider boundary. */
export function createShippedRepositoryProvider({ request, sources, outDirectory, compose = composeBundle, verify = verifyArchiveFile, into = undefined } = {}) {
  if (request === null || typeof request !== 'object') throw new TypeError('request is required');
  if (sources === null || typeof sources !== 'object') throw new TypeError('sources are required');
  if (typeof compose !== 'function') throw new TypeError('compose must be a function');
  if (typeof verify !== 'function') throw new TypeError('verify must be a function');
  return Object.freeze({
    async compose({ context, meta } = {}) {
      const result = await compose({ request, sources, outDirectory, signal: context?.signal, meta });
      if (result === null || typeof result !== 'object' || result.result === undefined || result.manifest === undefined || result.archivePath === undefined) throw new TypeError('shipped repository composer returned an invalid result');
      const archive = result.result.archive;
      const artifact = { uri: result.archivePath, digest: archive.sha256, size: archive.bytes, mediaType: 'application/zip', manifestDigest: archive.manifestDigest };
      const components = Array.isArray(result.manifest.components) ? result.manifest.components.map((component) => pack(repositoryComponentKind, [['json', component]])) : [];
      return {
        facts: [['status', result.result.status], ['json', result.result]],
        manifest: pack(repositoryManifestKind, [['json', result.manifest]]),
        archive: { kind: repositoryArtifactKind, facts: [['digest', artifact.digest], ['mediaType', artifact.mediaType], ['size', artifact.size], ['uri', artifact.uri], ['manifestDigest', artifact.manifestDigest]], slots: {} },
        components,
      };
    },
    async decompose({ archive, context } = {}) {
      const values = new Map((archive?.facts ?? []).map(([name, value]) => [name, value]));
      const archivePath = values.get('uri');
      if (typeof archivePath !== 'string' || archivePath.length === 0) throw new TypeError('repository archive artifact must contain a uri fact');
      const checked = await verify({ archivePath, into, expectedBundleDigest: values.get('digest'), signal: context?.signal });
      return { facts: [['status', 'verified'], ['json', checked]], slots: {} };
    },
  });
}
