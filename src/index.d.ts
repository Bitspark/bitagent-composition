export * from './data/model.js';
/** A recursive location in a compose/decompose operation. */
export type BundleNodePath = readonly (string | number)[];
/** Structured information attached to an operation failure. */
export interface BundleErrorDetails {
  readonly operation?: string;
  readonly path?: BundleNodePath | string;
  readonly kind?: string;
  readonly slot?: string;
  readonly index?: number;
  readonly cause?: unknown;
  readonly [key: string]: unknown;
}
export class BundleOperationError extends Error { code: string; details?: BundleErrorDetails; cause?: unknown }
export function composeBundle(input: { request: import('./data/model.js').BundleRequest; sources: import('./data/model.js').CompositionSources; outDirectory: string; signal?: AbortSignal }): Promise<{ archivePath: string; resultPath: string; result: import('./data/model.js').BundleResult; manifest: import('./data/model.js').BundleManifest; lockDigest: import('./data/model.js').Sha256; requestDigest: import('./data/model.js').Sha256 }>;
export function composeBundleDeclaration(input: { declaration: import('./data/model.js').BundleDeclaration; registry: BundleRegistrySurface; outDirectory?: string; archiveName?: string; sourceDateEpoch?: number }): Promise<{ archivePath: string; bundle: BundleHandle; recipeHash: import('./data/model.js').Sha256; bundleDigest: import('./data/model.js').Sha256; bytes: number }>;
export function extractBundleArchive(input: { archivePath: string; into: string; expectedBundleDigest?: import('./data/model.js').Sha256; expectedRecipeHash?: import('./data/model.js').Sha256; maxArchiveBytes?: number }): { archivePath: string; into: string; declaration: import('./data/model.js').BundleDeclaration; recipeHash: import('./data/model.js').Sha256; bundleDigest: import('./data/model.js').Sha256; bytes: number; files: readonly { name: string; bytes: Uint8Array; executable: boolean }[] };
export function decomposeBundleArchive(input: { archivePath: string; into: string; registry?: BundleRegistrySurface; verifyAgainstRegistry?: boolean; expectedBundleDigest?: import('./data/model.js').Sha256; expectedRecipeHash?: import('./data/model.js').Sha256; maxArchiveBytes?: number }): Promise<{ archivePath: string; into: string; declaration: import('./data/model.js').BundleDeclaration; recipeHash: import('./data/model.js').Sha256; bundleDigest: import('./data/model.js').Sha256; bytes: number; files: readonly { name: string; bytes: Uint8Array; executable: boolean }[]; bundle?: BundleHandle }>;
export function verifyArchiveFile(input: { archivePath: string; into: string; expectedBundleDigest?: import('./data/model.js').Sha256; expectedLockDigest?: import('./data/model.js').Sha256; expectedManifestDigest?: import('./data/model.js').Sha256; maxArchiveBytes?: number }): { proof: import('./data/model.js').VerifiedBundleContract; manifest: import('./data/model.js').BundleManifest; lock: import('./data/model.js').CompositionLock; archivePath: string; into: string; bytes: number };
/** Generic declaration archive identifier written beside the declaration entry. */
export const genericBundleArchiveForm: 'bitspark.bundle-archive/1';

/** A registry-owned physical result. Its path is operational and never part of a logical declaration. */
export interface BundleHandle { readonly kind: string; readonly path: string; readonly facts: readonly import('./data/model.js').BundleFact[]; readonly slots: import('./data/model.js').SlotMap<BundleHandle>; readonly materialized?: import('./data/model.js').DataPackMaterialization }
export interface BundleRegistrySurface {
  canonicalize(pack: import('./data/model.js').BundleDeclaration, phase?: 'logical'): import('./data/model.js').BundleDeclaration;
  canonicalize(pack: import('./data/model.js').DataPackMaterialization, phase: 'materialized'): import('./data/model.js').DataPackMaterialization;
  hash(pack: import('./data/model.js').BundleDeclaration | import('./data/model.js').DataPackMaterialization, phase?: 'logical' | 'materialized'): import('./data/model.js').Sha256;
  compose(declaration: import('./data/model.js').BundleDeclaration, options?: BundleOperationOptions): Promise<BundleHandle>;
  decompose(bundle: BundleHandle, options?: BundleOperationOptions): Promise<import('./data/model.js').DataPackDeclaration>;
  decomposePack(pack: import('./data/model.js').DataPackMaterialization, options?: BundleOperationOptions): Promise<import('./data/model.js').DataPackDeclaration>;
  withOperation<T>(callback: (operation: BundleOperationScope) => T | Promise<T>, options?: BundleOperationOptions): Promise<T>;
  readonly recipeHash?: (declaration: import('./data/model.js').BundleDeclaration) => import('./data/model.js').Sha256;
}
export interface BundleOperationScope {
  readonly signal: AbortSignal;
  acquire<T>(capability: CapabilityToken<T>): T;
  defer(cleanup: (outcome: 'success' | 'failure', error?: unknown) => void | Promise<void>): void;

  close(outcome?: 'success' | 'failure', error?: unknown): Promise<void>;
  compose(declaration: import('./data/model.js').BundleDeclaration): Promise<BundleHandle>;
  decompose(bundle: BundleHandle): Promise<import('./data/model.js').DataPackDeclaration>;
  decomposePack(pack: import('./data/model.js').DataPackMaterialization): Promise<import('./data/model.js').DataPackDeclaration>;
}
export interface BundleOutput {
  mkdir(relativePath?: string): Promise<void>;
  writeFile(relativePath: string, bytes: Uint8Array): Promise<void>;
  readFile(relativePath: string): Promise<Uint8Array>;
  setExecutable(relativePath: string, executable: boolean): Promise<void>;
  copy(bundle: import('./data/model.js').DataPackMaterialization | BundleHandle, relativePath?: string): Promise<void>;
  newContext(relativePath?: string): BundleOutput;
}
export interface BundleScope {
  readonly output?: BundleOutput;
  readonly input?: BundleInput;
  readonly signal?: AbortSignal;
  readonly operation?: BundleOperationScope;
  acquire?<T>(capability: CapabilityToken<T>): T;
  defer?(cleanup: (outcome: 'success' | 'failure', error?: unknown) => void | Promise<void>): void;
  newContext(segment?: string): BundleScope;
}
export interface BundleNodeMetadata {
  readonly operation: 'compose' | 'decompose';
  readonly path: readonly (string | number)[];
  readonly signal: AbortSignal;
}
export interface CapabilityToken<T> {
  readonly id: symbol;
  readonly name: string;
}
export type CapabilityProvider<T> = (scope: BundleOperationScope) => T;
export type CapabilityProviderMap = ReadonlyMap<CapabilityToken<unknown>, CapabilityProvider<unknown>>;
export interface DataPackContext<T> {
  context(): T;
  newContext(segment: string): DataPackContext<T>;
  /** Operation-scoped capability access. Implementations created by BundleRegistry always provide these. */
  readonly signal?: AbortSignal;
  acquire?<U>(capability: CapabilityToken<U>): U;
  defer?(cleanup: (outcome: 'success' | 'failure', error?: unknown) => void | Promise<void>): void;
}
export type BundleContextFactory<T> = (scope: BundleScope, meta: BundleNodeMetadata) => T;
export interface BundleComposeNode { readonly kind: string; readonly facts: readonly import('./data/model.js').BundleFact[]; readonly slots: import('./data/model.js').SlotMap<import('./data/model.js').DataPackMaterialization> }
export interface BundleDecomposeNode { readonly kind: string; readonly facts: readonly import('./data/model.js').BundleFact[]; readonly slots: import('./data/model.js').SlotMap<import('./data/model.js').DataPackDeclaration> }
export interface DataPackKind<TCompose = BundleOutput, TDecompose = BundleInput> {
  compose: (pack: BundleComposeNode, context: DataPackContext<TCompose>, meta: BundleNodeMetadata) => import('./data/model.js').DataPackMaterialization | Promise<import('./data/model.js').DataPackMaterialization>
  decompose?: (pack: BundleDecomposeNode, context: DataPackContext<TDecompose>, meta: BundleNodeMetadata) => import('./data/model.js').DataPackDeclaration | Promise<import('./data/model.js').DataPackDeclaration>
}
export type BundleRegistrationContexts<TCompose, TDecompose> = { compose?: BundleContextFactory<TCompose>; decompose?: BundleContextFactory<TDecompose> };
export class BundleRegistryError extends Error { code: string; details?: BundleErrorDetails }
export interface BundleOperationScopeFactory { openOperation(options?: BundleOperationOptions & { readonly capabilityProviders?: CapabilityProviderMap }): BundleOperationScope }
export interface BundleOperationOptions { readonly signal?: AbortSignal; readonly capabilityProviders?: CapabilityProviderMap }
export interface BundleRegistryOptions { sessionDirectory?: string; scopeFactory?: BundleOperationScopeFactory; operationScopeFactory?: BundleOperationScopeFactory; capabilityProviders?: CapabilityProviderMap }
export class BundleRegistry {
  constructor(options?: BundleRegistryOptions);
  readonly sessionDirectory: string;
  register<TCompose = BundleOutput, TDecompose = BundleInput>(kind: string, implementation: DataPackKind<TCompose, TDecompose>, contexts?: BundleContextFactory<TCompose> | BundleRegistrationContexts<TCompose, TDecompose> | import('./data/model.js').KindSlotSchema | import('./data/model.js').DataPackContract, schema?: import('./data/model.js').KindSlotSchema | import('./data/model.js').DataPackContract): this;
  recipeHash(declaration: import('./data/model.js').BundleDeclaration): import('./data/model.js').Sha256;
  canonicalize(declaration: import('./data/model.js').BundleDeclaration, phase?: 'logical'): import('./data/model.js').BundleDeclaration;
  canonicalize(pack: import('./data/model.js').DataPackMaterialization, phase: 'materialized'): import('./data/model.js').DataPackMaterialization;
  hash(pack: import('./data/model.js').BundleDeclaration | import('./data/model.js').DataPackMaterialization, phase?: 'logical' | 'materialized'): import('./data/model.js').Sha256;
  compose(declaration: import('./data/model.js').BundleDeclaration, options?: BundleOperationOptions): Promise<BundleHandle>;
  decompose(bundle: BundleHandle, options?: BundleOperationOptions): Promise<import('./data/model.js').DataPackDeclaration>;
  decomposePack(pack: import('./data/model.js').DataPackMaterialization, options?: BundleOperationOptions): Promise<import('./data/model.js').DataPackDeclaration>;
  withOperation<T>(callback: (operation: BundleOperationScope) => T | Promise<T>, options?: BundleOperationOptions): Promise<T>;
  close(): void;
  dispose(): void;
}
export function canonicalizeBundleDeclaration(declaration: import('./data/model.js').BundleDeclaration, schema?: import('./data/model.js').BundleSlotSchemaResolver): import('./data/model.js').BundleDeclaration;
export function capability<T = unknown>(name: string): CapabilityToken<T>;
export function capability<T = unknown>(name: string, create: (scope: import('./spi/scope.js').ManagedScope) => T): import('./spi/scope.js').Capability<T>;
export function createBundleRegistry(options?: BundleRegistryOptions): BundleRegistry;
export const bundleAssemblyKind: 'bitspark.bundle-assembly/1';
export const bundleAssemblyManifestForm: 'bitspark.bundle-assembly-manifest/v2';
export const bundleAssemblyComposer: DataPackKind;
export function registerBundleAssembly(registry: Pick<BundleRegistry, 'register'>): BundleRegistry;
export class BundleInputError extends Error { code: string; details?: BundleErrorDetails }
export interface BundleInputEntry { path: string; type: 'file' | 'directory'; executable: boolean }
export interface BundleInput { readonly bundle: Pick<BundleHandle, 'path' | 'facts'>; readFile(relativePath: string): Promise<Uint8Array>; list(relativePath?: string): Promise<readonly BundleInputEntry[]>; child(relativePath: string, facts?: readonly import('./data/model.js').BundleFact[]): BundleInput }
export interface BundleDecomposition { readonly facts: readonly import('./data/model.js').BundleFact[]; readonly slots: import('./data/model.js').SlotMap<BundleInput>; readonly manifest?: unknown }
export function createBundleInput(bundle: Pick<BundleHandle, 'path' | 'facts'>): BundleInput;
export function decomposeBundleAssembly(input: BundleInput | Pick<BundleHandle, 'path' | 'facts'>): Promise<BundleDecomposition>;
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
  DigestService,
} from './spi/datapack.js';
