export * from './phase1.d.ts';
export class BundleOperationError extends Error { code: string; details?: unknown }
export function composeBundle(input: { request: import('./phase1.d.ts').BundleRequest; sources: import('./phase1.d.ts').CompositionSources; outDirectory: string }): { archivePath: string; resultPath: string; result: import('./phase1.d.ts').BundleResult; manifest: import('./phase1.d.ts').BundleManifest; lockDigest: import('./phase1.d.ts').Sha256; requestDigest: import('./phase1.d.ts').Sha256 };
export function composeBundleDeclaration(input: { declaration: import('./phase1.d.ts').BundleDeclaration; registry: BundleRegistry; outDirectory?: string; archiveName?: string; sourceDateEpoch?: number }): Promise<{ archivePath: string; bundle: BundleHandle; recipeHash: import('./phase1.d.ts').Sha256; bundleDigest: import('./phase1.d.ts').Sha256; bytes: number }>;
export function extractBundleArchive(input: { archivePath: string; into: string; expectedBundleDigest?: import('./phase1.d.ts').Sha256; expectedRecipeHash?: import('./phase1.d.ts').Sha256; maxArchiveBytes?: number }): { archivePath: string; into: string; declaration: import('./phase1.d.ts').BundleDeclaration; recipeHash: import('./phase1.d.ts').Sha256; bundleDigest: import('./phase1.d.ts').Sha256; bytes: number; files: readonly { name: string; bytes: Uint8Array; executable: boolean }[] };
export function decomposeBundleArchive(input: { archivePath: string; into: string; registry?: BundleRegistry; expectedBundleDigest?: import('./phase1.d.ts').Sha256; expectedRecipeHash?: import('./phase1.d.ts').Sha256; maxArchiveBytes?: number }): Promise<{ archivePath: string; into: string; declaration: import('./phase1.d.ts').BundleDeclaration; recipeHash: import('./phase1.d.ts').Sha256; bundleDigest: import('./phase1.d.ts').Sha256; bytes: number; files: readonly { name: string; bytes: Uint8Array; executable: boolean }[]; bundle?: BundleHandle }>;
export function verifyArchiveFile(input: { archivePath: string; into: string; expectedBundleDigest?: import('./phase1.d.ts').Sha256; expectedLockDigest?: import('./phase1.d.ts').Sha256; expectedManifestDigest?: import('./phase1.d.ts').Sha256; maxArchiveBytes?: number }): { proof: import('./phase1.d.ts').VerifiedBundleContract; manifest: import('./phase1.d.ts').BundleManifest; lock: import('./phase1.d.ts').CompositionLock; archivePath: string; into: string; bytes: number };

/** A registry-owned physical result. Its path is operational and never part of a logical declaration. */
export interface BundleHandle { readonly kind: string; readonly path: string; readonly facts: readonly import('./phase1.d.ts').BundleFact[]; readonly slots: Readonly<Record<string, BundleHandle>> }
export interface BundleMaterialization { readonly facts: readonly import('./phase1.d.ts').BundleFact[] }
export interface BundleOutput {
  mkdir(relativePath?: string): Promise<void>;
  writeFile(relativePath: string, bytes: Uint8Array): Promise<void>;
  readFile(relativePath: string): Promise<Uint8Array>;
  setExecutable(relativePath: string, executable: boolean): Promise<void>;
  copy(bundle: BundleHandle, relativePath?: string): Promise<void>;
  newContext(relativePath?: string): BundleOutput;
}
export interface BundleScope { readonly output?: BundleOutput; readonly input?: BundleInput; newContext(segment?: string): BundleScope }
export interface DataPackContext<T> { context(): T; newContext(segment: string): DataPackContext<T> }
export type BundleContextFactory<T> = (scope: BundleScope) => T;
/** A path-free logical recursive declaration. */
export interface DataPack { readonly kind: string; readonly facts: readonly import('./phase1.d.ts').BundleFact[]; readonly slots: Readonly<Record<string, DataPack>> }
/** The registry-resolved form supplied to a composer. */
export interface ResolvedDataPack { readonly kind: string; readonly facts: readonly import('./phase1.d.ts').BundleFact[]; readonly slots: Readonly<Record<string, BundleHandle>> }
export interface DecomposeNode { readonly kind: string; readonly facts: readonly import('./phase1.d.ts').BundleFact[]; readonly slots: Readonly<Record<string, DataPack>> }
export interface DataPackKind<TCompose = BundleOutput, TDecompose = BundleInput> {
  compose: (pack: ResolvedDataPack, context: DataPackContext<TCompose>) => BundleMaterialization | Promise<BundleMaterialization>
  decompose?: (pack: DecomposeNode, context: DataPackContext<TDecompose>) => DataPack | Promise<DataPack>
}
export type BundleRegistrationContexts<TCompose, TDecompose> = { compose?: BundleContextFactory<TCompose>; decompose?: BundleContextFactory<TDecompose> };
export class BundleRegistryError extends Error { code: string; details?: unknown }
export interface BundleRegistryOptions { sessionDirectory?: string }
export class BundleRegistry {
  constructor(options?: BundleRegistryOptions);
  readonly sessionDirectory: string;
  register<TCompose = BundleOutput, TDecompose = BundleInput>(kind: string, implementation: DataPackKind<TCompose, TDecompose>, contexts?: BundleContextFactory<TCompose> | BundleRegistrationContexts<TCompose, TDecompose>): this;
  recipeHash(declaration: import('./phase1.d.ts').BundleDeclaration): import('./phase1.d.ts').Sha256;
  compose(declaration: import('./phase1.d.ts').BundleDeclaration): Promise<BundleHandle>;
  decompose(bundle: BundleHandle): Promise<DataPack>;
  close(): void;
  dispose(): void;
}
export function canonicalizeBundleDeclaration(declaration: import('./phase1.d.ts').BundleDeclaration): import('./phase1.d.ts').BundleDeclaration;
export function createBundleRegistry(options?: BundleRegistryOptions): BundleRegistry;
export const bundleAssemblyKind: 'bitspark.bundle-assembly/1';
export const bundleAssemblyManifestForm: 'bitspark.bundle-assembly-manifest/v1';
export const bundleAssemblyComposer: DataPackKind;
export function registerBundleAssembly(registry: Pick<BundleRegistry, 'register'>): BundleRegistry;
export class BundleInputError extends Error { code: string; details?: unknown }
export interface BundleInputEntry { path: string; type: 'file' | 'directory'; executable: boolean }
export interface BundleInput { readonly bundle: Pick<BundleHandle, 'path' | 'facts'>; readFile(relativePath: string): Promise<Uint8Array>; list(relativePath?: string): Promise<readonly BundleInputEntry[]>; child(relativePath: string, facts?: readonly import('./phase1.d.ts').BundleFact[]): BundleInput }
export interface BundleDecomposition { readonly facts: readonly import('./phase1.d.ts').BundleFact[]; readonly slots: Readonly<Record<string, BundleInput>>; readonly manifest?: unknown }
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
