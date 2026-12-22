export * from './data/model.js';
import type { BundleRegistry, BundleNodePath, BundleErrorDetails, BundleHandle, BundleRegistrySurface, BundleOperationScope, BundleOutput, BundleScope, BundleNodeMetadata, CapabilityToken, CapabilityProvider, CapabilityProviderMap, DataPackContext, BundleContextFactory, BundleComposeNode, BundleDecomposeNode, DataPackKind, BundleRegistrationContexts, BundleRegistryError, BundleOperationScopeFactory, BundleOperationOptions, BundleRegistryOptions, BundleInput, BundleDecomposition, BundleInputEntry } from './providers/bundle-registry.js';
export type { BundleNodePath, BundleErrorDetails, BundleHandle, BundleRegistrySurface, BundleOperationScope, BundleOutput, BundleScope, BundleNodeMetadata, CapabilityToken, CapabilityProvider, CapabilityProviderMap, DataPackContext, BundleContextFactory, BundleComposeNode, BundleDecomposeNode, DataPackKind, BundleRegistrationContexts, BundleOperationScopeFactory, BundleOperationOptions, BundleRegistryOptions, BundleInput, BundleDecomposition, BundleInputEntry } from './providers/bundle-registry.js';
export { BundleRegistry, BundleRegistryError } from './providers/bundle-registry.js';
export class BundleOperationError extends Error { code: string; details?: BundleErrorDetails; cause?: unknown }
export function composeBundle(input: { request: import('./data/model.js').BundleRequest; sources: import('./data/model.js').CompositionSources; outDirectory: string; signal?: AbortSignal }): Promise<{ archivePath: string; resultPath: string; result: import('./data/model.js').BundleResult; manifest: import('./data/model.js').BundleManifest; lockDigest: import('./data/model.js').Sha256; requestDigest: import('./data/model.js').Sha256 }>;
export function composeBundleDeclaration(input: { declaration: import('./data/model.js').BundleDeclaration; registry: BundleRegistrySurface; outDirectory?: string; archiveName?: string; sourceDateEpoch?: number }): Promise<{ archivePath: string; bundle: BundleHandle; recipeHash: import('./data/model.js').Sha256; bundleDigest: import('./data/model.js').Sha256; bytes: number }>;
export function extractBundleArchive(input: { archivePath: string; into: string; expectedBundleDigest?: import('./data/model.js').Sha256; expectedRecipeHash?: import('./data/model.js').Sha256; maxArchiveBytes?: number }): { archivePath: string; into: string; declaration: import('./data/model.js').BundleDeclaration; recipeHash: import('./data/model.js').Sha256; bundleDigest: import('./data/model.js').Sha256; bytes: number; files: readonly { name: string; bytes: Uint8Array; executable: boolean }[] };
export function decomposeBundleArchive(input: { archivePath: string; into: string; registry?: BundleRegistrySurface; verifyAgainstRegistry?: boolean; expectedBundleDigest?: import('./data/model.js').Sha256; expectedRecipeHash?: import('./data/model.js').Sha256; maxArchiveBytes?: number }): Promise<{ archivePath: string; into: string; declaration: import('./data/model.js').BundleDeclaration; recipeHash: import('./data/model.js').Sha256; bundleDigest: import('./data/model.js').Sha256; bytes: number; files: readonly { name: string; bytes: Uint8Array; executable: boolean }[]; bundle?: BundleHandle }>;
export function verifyArchiveFile(input: { archivePath: string; into: string; expectedBundleDigest?: import('./data/model.js').Sha256; expectedLockDigest?: import('./data/model.js').Sha256; expectedManifestDigest?: import('./data/model.js').Sha256; maxArchiveBytes?: number }): { proof: import('./data/model.js').VerifiedBundleContract; manifest: import('./data/model.js').BundleManifest; lock: import('./data/model.js').CompositionLock; archivePath: string; into: string; bytes: number };
export const genericBundleArchiveForm: 'bitspark.bundle-archive/1';
export function canonicalizeBundleDeclaration(declaration: import('./data/model.js').BundleDeclaration, schema?: import('./data/model.js').BundleSlotSchemaResolver): import('./data/model.js').BundleDeclaration;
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
  DataPackCacheStore,
  DigestService,
} from './spi/datapack.js';
