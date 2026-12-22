import type { BundleFact, BundleDeclaration, DataPackDeclaration, DataPackMaterialization, BundleSlotSchemaResolver, KindSlotSchema, DataPackContract, SlotMap, Sha256 } from '../data/model.js';
import type { CapabilityBindings } from '../spi/scope.js';
import type { CachePolicy, DataPackCacheStore } from '../spi/registry.js';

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
/** A registry-owned physical result. Its path is operational and never part of a logical declaration. */
export interface BundleHandle { readonly kind: string; readonly path: string; readonly facts: readonly import('../data/model.js').BundleFact[]; readonly slots: import('../data/model.js').SlotMap<BundleHandle>; readonly materialized?: import('../data/model.js').DataPackMaterialization }
export interface BundleRegistrySurface {
  canonicalize(pack: import('../data/model.js').BundleDeclaration, phase?: 'logical'): import('../data/model.js').BundleDeclaration;
  canonicalize(pack: import('../data/model.js').DataPackMaterialization, phase: 'materialized'): import('../data/model.js').DataPackMaterialization;
  hash(pack: import('../data/model.js').BundleDeclaration | import('../data/model.js').DataPackMaterialization, phase?: 'logical' | 'materialized'): import('../data/model.js').Sha256;
  compose(declaration: import('../data/model.js').BundleDeclaration, options?: BundleOperationOptions): Promise<BundleHandle>;
  decompose(bundle: BundleHandle, options?: BundleOperationOptions): Promise<import('../data/model.js').DataPackDeclaration>;
  decomposePack(pack: import('../data/model.js').DataPackMaterialization, options?: BundleOperationOptions): Promise<import('../data/model.js').DataPackDeclaration>;
  withOperation<T>(callback: (operation: BundleOperationScope) => T | Promise<T>, options?: BundleOperationOptions): Promise<T>;
  readonly recipeHash?: (declaration: import('../data/model.js').BundleDeclaration) => import('../data/model.js').Sha256;
}
export interface BundleOperationScope {
  readonly signal: AbortSignal;
  acquire<T>(capability: CapabilityToken<T>): T;
  defer(cleanup: (outcome: 'success' | 'failure', error?: unknown) => void | Promise<void>): void;

  close(outcome?: 'success' | 'failure', error?: unknown): Promise<void>;
  compose(declaration: import('../data/model.js').BundleDeclaration): Promise<BundleHandle>;
  decompose(bundle: BundleHandle): Promise<import('../data/model.js').DataPackDeclaration>;
  decomposePack(pack: import('../data/model.js').DataPackMaterialization): Promise<import('../data/model.js').DataPackDeclaration>;
}
export interface BundleOutput {
  mkdir(relativePath?: string): Promise<void>;
  writeFile(relativePath: string, bytes: Uint8Array): Promise<void>;
  readFile(relativePath: string): Promise<Uint8Array>;
  setExecutable(relativePath: string, executable: boolean): Promise<void>;
  copy(bundle: import('../data/model.js').DataPackMaterialization | BundleHandle, relativePath?: string): Promise<void>;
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
export interface BundleComposeNode { readonly kind: string; readonly facts: readonly import('../data/model.js').BundleFact[]; readonly slots: import('../data/model.js').SlotMap<import('../data/model.js').DataPackMaterialization> }
export interface BundleDecomposeNode { readonly kind: string; readonly facts: readonly import('../data/model.js').BundleFact[]; readonly slots: import('../data/model.js').SlotMap<import('../data/model.js').DataPackDeclaration> }
export interface DataPackKind<TCompose = BundleOutput, TDecompose = BundleInput> {
  compose: (pack: BundleComposeNode, context: DataPackContext<TCompose>, meta: BundleNodeMetadata) => import('../data/model.js').DataPackMaterialization | Promise<import('../data/model.js').DataPackMaterialization>
  decompose?: (pack: BundleDecomposeNode, context: DataPackContext<TDecompose>, meta: BundleNodeMetadata) => import('../data/model.js').DataPackDeclaration | Promise<import('../data/model.js').DataPackDeclaration>
}
export type BundleRegistrationContexts<TCompose, TDecompose> = { compose?: BundleContextFactory<TCompose>; decompose?: BundleContextFactory<TDecompose> };
export class BundleRegistryError extends Error { code: string; details?: BundleErrorDetails }
export interface BundleOperationScopeFactory { openOperation(options?: BundleOperationOptions & { readonly capabilityProviders?: CapabilityProviderMap }): BundleOperationScope }
export interface BundleOperationOptions { readonly signal?: AbortSignal; readonly capabilityProviders?: CapabilityProviderMap; readonly capabilityBindings?: CapabilityBindings; readonly environmentFingerprint?: string }
export interface BundleRegistryOptions { sessionDirectory?: string; scopeFactory?: BundleOperationScopeFactory; operationScopeFactory?: BundleOperationScopeFactory; capabilityProviders?: CapabilityProviderMap; capabilityBindings?: CapabilityBindings; cachePolicy?: CachePolicy; environmentFingerprint?: string; codecVersion?: string; providerIdentity?: string; executionPolicy?: string; cacheStore?: DataPackCacheStore }
export class BundleRegistry {
  constructor(options?: BundleRegistryOptions);
  readonly sessionDirectory: string;
  register<TCompose = BundleOutput, TDecompose = BundleInput>(kind: string, implementation: DataPackKind<TCompose, TDecompose>, contexts?: BundleContextFactory<TCompose> | BundleRegistrationContexts<TCompose, TDecompose> | import('../data/model.js').KindSlotSchema | import('../data/model.js').DataPackContract, schema?: import('../data/model.js').KindSlotSchema | import('../data/model.js').DataPackContract): this;
  recipeHash(declaration: import('../data/model.js').BundleDeclaration): import('../data/model.js').Sha256;
  canonicalize(declaration: import('../data/model.js').BundleDeclaration, phase?: 'logical'): import('../data/model.js').BundleDeclaration;
  canonicalize(pack: import('../data/model.js').DataPackMaterialization, phase: 'materialized'): import('../data/model.js').DataPackMaterialization;
  hash(pack: import('../data/model.js').BundleDeclaration | import('../data/model.js').DataPackMaterialization, phase?: 'logical' | 'materialized'): import('../data/model.js').Sha256;
  compose(declaration: import('../data/model.js').BundleDeclaration, options?: BundleOperationOptions): Promise<BundleHandle>;
  decompose(bundle: BundleHandle, options?: BundleOperationOptions): Promise<import('../data/model.js').DataPackDeclaration>;
  decomposePack(pack: import('../data/model.js').DataPackMaterialization, options?: BundleOperationOptions): Promise<import('../data/model.js').DataPackDeclaration>;
  withOperation<T>(callback: (operation: BundleOperationScope) => T | Promise<T>, options?: BundleOperationOptions): Promise<T>;
  close(): void;
  dispose(): void;
}


export class BundleInputError extends Error { code: string; details?: BundleErrorDetails }
export interface BundleInputEntry { path: string; type: 'file' | 'directory'; executable: boolean }
export interface BundleInput { readonly bundle: Pick<BundleHandle, 'path' | 'facts'>; readFile(relativePath: string): Promise<Uint8Array>; list(relativePath?: string): Promise<readonly BundleInputEntry[]>; child(relativePath: string, facts?: readonly BundleFact[]): BundleInput }
export interface BundleDecomposition { readonly facts: readonly BundleFact[]; readonly slots: SlotMap<BundleInput>; readonly manifest?: unknown }
export function createBundleInput(bundle: Pick<BundleHandle, 'path' | 'facts'>): BundleInput;
export function decomposeBundleAssembly(input: BundleInput | Pick<BundleHandle, 'path' | 'facts'>): Promise<BundleDecomposition>;
export function createBundleRegistry(options?: BundleRegistryOptions): BundleRegistry;
