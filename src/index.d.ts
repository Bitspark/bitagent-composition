export * from './data/model.js';
import type { BundleRegistry, BundleNodePath, BundleErrorDetails, BundleHandle, BundleRegistrySurface, BundleOperationScope, BundleOutput, BundleScope, BundleNodeMetadata, CapabilityToken, CapabilityProvider, CapabilityProviderMap, DataPackContext, BundleContextFactory, BundleComposeNode, BundleDecomposeNode, DataPackKind, BundleRegistrationContexts, BundleOperationScopeFactory, BundleOperationOptions, BundleRegistryOptions, BundleCachePolicy, BundleInput, BundleDecomposition, BundleInputEntry } from './providers/bundle-registry.js';
export type { BundleNodePath, BundleErrorDetails, BundleHandle, BundleRegistrySurface, BundleOperationScope, BundleOutput, BundleScope, BundleNodeMetadata, CapabilityToken, CapabilityProvider, CapabilityProviderMap, DataPackContext, BundleContextFactory, BundleComposeNode, BundleDecomposeNode, DataPackKind, BundleRegistrationContexts, BundleOperationScopeFactory, BundleOperationOptions, BundleRegistryOptions, BundleCachePolicy, BundleInput, BundleDecomposition, BundleInputEntry } from './providers/bundle-registry.js';
export { BundleRegistry, BundleRegistryError } from './providers/bundle-registry.js';
export { BundleOperationError, composeBundle, composeBundleDeclaration, extractBundleArchive, decomposeBundleArchive, verifyArchiveFile, genericBundleArchiveForm } from './providers/repository-composition.js';
export { canonicalizeBundleDeclaration } from './data/pack/model.js';
export function capability<T = unknown>(name: string): CapabilityToken<T>;
export function capability<T = unknown>(name: string, create: (scope: import('./spi/scope.js').ManagedScope) => T): import('./spi/scope.js').Capability<T>;
export function createBundleRegistry(options?: BundleRegistryOptions): BundleRegistry;
export const bundleAssemblyKind: 'bitspark.bundle-assembly/1';
export const bundleAssemblyManifestForm: 'bitspark.bundle-assembly-manifest/v2';
export const bundleAssemblyComposer: DataPackKind;
export function registerBundleAssembly(registry: Pick<BundleRegistry, 'register'>): BundleRegistry;
export const repositoryBundleKind: 'bitspark.repository/1';
export const repositoryComposer: DataPackKind;
export function registerRepositoryComposer(registry: BundleRegistry): BundleRegistry;
export const FILE_BUNDLE_KIND: 'bitspark.bundle.file/1';
export const DIRECTORY_BUNDLE_KIND: 'bitspark.bundle.directory/1';
export const fileBundleComposer: DataPackKind;
export const directoryBundleComposer: DataPackKind;
export function registerBasicComposers(registry: BundleRegistry): BundleRegistry;
export * from './providers/command-runner.js';
export {
  repositoryBundleKind as repositoryProviderBundleKind,
  repositoryLockKind,
  repositoryPickKind,
  repositoryArtifactKind,
  repositoryManifestKind,
  repositoryComponentKind,
  artifactReference,
  createRepositoryBundleCodec,
  createRepositoryBundleProvider,
  repositoryBundleContract,
} from './codecs/repository-bundle-provider.js';
export { DataPackRegistry, DataPackRegistryError, DataPackError } from './core/registry.js';
export type {
  Awaitable,
  DataPackPhase,
  DataPackNodePath,
  DataPackNodeMetadata,
  DataPackErrorDetails,
  Capability,
  CapabilityBinding,
  CapabilityBindings,
  ContextScope,
  ManagedScope,
  OperationScope,
  OperationScopeFactory,
  RegistryOptions,
  ComposeNode,
  DecomposeNode,
  NodeMetadata,
  DataPackCodec,
  DataPackRegistration,
  DataPackRegistrySurface,
  DataPackRegistryOptions,
  CachePolicy,
  DataPackCacheRecord,
  DataPackCacheStore,
  DigestService,
} from './spi/datapack.js';
export * from './cli/index.js';
export * from './v2/index.js';
export { createRepositoryRegistryV2, repositoryV2Kinds, repositoryV2Registration } from './providers/repository/v2.js';
export type { RepositoryV2Provider } from './providers/repository/v2.js';
export * from './codecs/repository-reader.js';
export * from './providers/repository/reader.js';
