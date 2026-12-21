export * from './phase1.d.ts';
export class BundleOperationError extends Error { code: string; details?: unknown }
export function composeBundle(input: { request: import('./phase1.d.ts').BundleRequest; sources: import('./phase1.d.ts').CompositionSources; outDirectory: string }): { archivePath: string; resultPath: string; result: import('./phase1.d.ts').BundleResult; manifest: import('./phase1.d.ts').BundleManifest; lockDigest: import('./phase1.d.ts').Sha256; requestDigest: import('./phase1.d.ts').Sha256 };
export function composeBundleDeclaration(input: { declaration: import('./phase1.d.ts').BundleDeclaration; registry: BundleRegistry; outDirectory?: string; archiveName?: string; sourceDateEpoch?: number }): Promise<{ archivePath: string; bundle: Bundle; recipeHash: import('./phase1.d.ts').Sha256; bundleDigest: import('./phase1.d.ts').Sha256; bytes: number }>;
export function verifyArchiveFile(input: { archivePath: string; into: string; expectedBundleDigest?: import('./phase1.d.ts').Sha256; expectedLockDigest?: import('./phase1.d.ts').Sha256; expectedManifestDigest?: import('./phase1.d.ts').Sha256; maxArchiveBytes?: number }): { proof: import('./phase1.d.ts').VerifiedBundleContract; manifest: import('./phase1.d.ts').BundleManifest; lock: import('./phase1.d.ts').CompositionLock; archivePath: string; into: string; bytes: number };
export interface Bundle { readonly path: string; readonly facts: readonly import('./phase1.d.ts').BundleFact[] }
export interface BundleMaterialization { readonly path?: string; readonly facts: readonly import('./phase1.d.ts').BundleFact[] }
export interface BundleOutput {
  mkdir(relativePath?: string): Promise<void>;
  writeFile(relativePath: string, bytes: Uint8Array): Promise<void>;
  readFile(relativePath: string): Promise<Uint8Array>;
  setExecutable(relativePath: string, executable: boolean): Promise<void>;
  copy(bundle: Bundle, relativePath?: string): Promise<void>;
  newContext(relativePath?: string): BundleOutput;
}
export interface BundleContext { readonly output: BundleOutput }
export type BundleMaterializer = { materialize: (facts: readonly import('./phase1.d.ts').BundleFact[], slots: Readonly<Record<string, Bundle>>, context: BundleContext) => BundleMaterialization | Promise<BundleMaterialization> };
export class BundleRegistryError extends Error { code: string; details?: unknown }
export interface BundleRegistryOptions { sessionDirectory?: string }
export class BundleRegistry {
  constructor(options?: BundleRegistryOptions);
  readonly sessionDirectory: string;
  register(kind: string, implementation: BundleMaterializer): this;
  recipeHash(declaration: import('./phase1.d.ts').BundleDeclaration): import('./phase1.d.ts').Sha256;
  bundle(declaration: import('./phase1.d.ts').BundleDeclaration): Promise<Bundle>;
  materialize(declaration: import('./phase1.d.ts').BundleDeclaration): Promise<Bundle>;
  close(): void;
  dispose(): void;
}
export function canonicalizeBundleDeclaration(declaration: import('./phase1.d.ts').BundleDeclaration): import('./phase1.d.ts').BundleDeclaration;
export function createBundleRegistry(options?: BundleRegistryOptions): BundleRegistry;
export function materializeBundleDeclaration(input: { declaration: import('./phase1.d.ts').BundleDeclaration; registry: BundleRegistry }): Promise<Bundle>;
export const bundleAssemblyKind: 'bitspark.bundle-assembly/1';
export const bundleAssemblyManifestForm: 'bitspark.bundle-assembly-manifest/v1';
export const bundleAssemblyMaterializer: BundleMaterializer;
export function registerBundleAssembly(registry: Pick<BundleRegistry, 'register'>): BundleRegistry;
export const repositoryBundleKind: 'bitspark.repository/1';
export const repositoryMaterializer: BundleMaterializer;
export function registerRepositoryMaterializer(registry: BundleRegistry): BundleRegistry;
export const FILE_BUNDLE_KIND: 'bitspark.bundle.file/1';
export const DIRECTORY_BUNDLE_KIND: 'bitspark.bundle.directory/1';
export const fileBundleMaterializer: BundleMaterializer;
export const directoryBundleMaterializer: BundleMaterializer;
export function registerBasicBundleKinds(registry: BundleRegistry): BundleRegistry;
