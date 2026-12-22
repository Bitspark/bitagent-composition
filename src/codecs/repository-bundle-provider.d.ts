import type { BundleFact, DataPackContract, DataPackDeclaration, DataPackMaterialization, SlotMap } from '../data/pack/model.js';
import type { BundleNodeMetadata, BundleOperationScope, CapabilityToken, DataPackContext, DataPackKind } from '../providers/bundle-registry.js';
import type { ComposeNode, DataPackCodec, DecomposeNode, NodeMetadata } from '../spi/codec.js';
import type { ContextScope } from '../spi/scope.js';

export const repositoryProviderBundleKind: 'bitspark.repository.bundle/1';
export const repositoryLockKind: 'bitspark.lock/1';
export const repositoryPickKind: 'bitspark.pick/1';
export const repositoryArtifactKind: 'bitspark.artifact.ref/1';
export const repositoryManifestKind: 'bitspark.repository.manifest/1';
export const repositoryComponentKind: 'bitspark.repository.component/1';

export interface RepositoryArtifactReference extends DataPackMaterialization {
  readonly kind: typeof repositoryArtifactKind;
}
export type RepositoryAwaitable<T> = T | PromiseLike<T>;
export interface RepositoryFileEntry { readonly path: string; readonly bytes: Uint8Array; readonly executable?: boolean; readonly type?: 'file' | 'symlink'; readonly target?: string }
export interface RepositoryGitCapability {
  worktreeRoot(root: string, options?: { readonly signal?: AbortSignal }): RepositoryAwaitable<string>;
  head(root: string, options?: { readonly signal?: AbortSignal }): RepositoryAwaitable<string>;
  trackedFiles(root: string, options?: { readonly subdirectory?: string; readonly signal?: AbortSignal }): RepositoryAwaitable<readonly RepositoryFileEntry[]>;
  hasDirtyWorktree(root: string, options?: { readonly signal?: AbortSignal }): RepositoryAwaitable<boolean>;
  treeDigest?(root: string, options?: { readonly subdirectory?: string; readonly signal?: AbortSignal }): RepositoryAwaitable<string>;
}
export interface RepositoryWorkspace { readonly path: string; cleanup(): RepositoryAwaitable<void> }
export interface RepositoryWorkspaceCapability { create(options?: { readonly sourceRoot?: string; readonly signal?: AbortSignal }): RepositoryAwaitable<RepositoryWorkspace> }
export interface RepositoryCommandResult { readonly exitCode: number | null; readonly signal?: string; readonly stdout: Uint8Array; readonly stderr: Uint8Array; readonly durationMs?: number }
export interface RepositoryCommandCapability {
  run(command: readonly string[], options: { readonly cwd: string; readonly env?: Readonly<Record<string, string | undefined>>; readonly signal?: AbortSignal; readonly timeoutMs?: number }): Promise<RepositoryCommandResult>;
}
export interface RepositoryArchiveWriteResult { readonly artifact: RepositoryArtifactReference }
export interface RepositoryArchiveCapability {
  write(entries: readonly RepositoryFileEntry[], options?: { readonly sourceDateEpoch?: number; readonly signal?: AbortSignal }): Promise<RepositoryArchiveWriteResult>;
  read(artifact: RepositoryArtifactReference, options?: { readonly signal?: AbortSignal }): Promise<Uint8Array>;
  verify(artifact: RepositoryArtifactReference, options?: { readonly signal?: AbortSignal }): Promise<void>;
}
export interface RepositoryArtifactCapability {
  put(bytes: Uint8Array, metadata?: { readonly uri?: string; readonly mediaType?: string; readonly manifestDigest?: string; readonly signal?: AbortSignal }): Promise<RepositoryArtifactReference>;
  resolve(artifact: RepositoryArtifactReference, options?: { readonly signal?: AbortSignal }): Promise<Uint8Array>;
}
export interface RepositoryBundleServices {
  readonly git: RepositoryGitCapability;
  readonly workspaces: RepositoryWorkspaceCapability;
  readonly commands: RepositoryCommandCapability;
  readonly archives: RepositoryArchiveCapability;
  readonly artifacts: RepositoryArtifactCapability;
}
/** Resolves capabilities inside the current registry operation. The context
 * exposes the operation's cached acquire/defer surface, so providers never
 * need global service state. */
export interface RepositoryBundleOperationContext extends ContextScope {
  readonly context?: () => unknown;
  readonly newContext?: (segment: string) => RepositoryBundleOperationContext;
  readonly signal: AbortSignal;
  acquire<T>(capability: CapabilityToken<T>): T;
  defer(cleanup: (outcome: 'success' | 'failure', error?: unknown) => void | Promise<void>): void;
}
export type RepositoryBundleServiceFactory = (context: RepositoryBundleOperationContext, meta?: NodeMetadata) => RepositoryBundleServices | Promise<RepositoryBundleServices>;
export interface RepositoryBundleComposeInput {
  readonly node: ComposeNode;
  readonly output?: unknown;
  readonly context: RepositoryBundleOperationContext;
  readonly meta?: NodeMetadata;
}
export interface RepositoryBundleDecomposeInput {
  readonly node: DecomposeNode;
  readonly archive: RepositoryArtifactReference;
  readonly input?: unknown;
  readonly context: RepositoryBundleOperationContext;
  readonly meta?: NodeMetadata;
}
export interface RepositoryBundleComposeResult {
  readonly facts: readonly BundleFact[];
  readonly manifest: DataPackMaterialization;
  readonly archive: RepositoryArtifactReference;
  readonly components?: readonly DataPackMaterialization[];
}
export interface RepositoryBundleDecomposeResult {
  readonly facts: readonly BundleFact[];
  readonly slots: SlotMap<DataPackDeclaration>;
}
export interface RepositoryBundleProvider {
  compose(input: RepositoryBundleComposeInput & { readonly services?: RepositoryBundleServices }): RepositoryBundleComposeResult | Promise<RepositoryBundleComposeResult>;
  decompose(input: RepositoryBundleDecomposeInput & { readonly services?: RepositoryBundleServices }): RepositoryBundleDecomposeResult | Promise<RepositoryBundleDecomposeResult>;
}
export type RepositoryBundleCodec = DataPackCodec<unknown, unknown> & DataPackKind<unknown, unknown>;
export interface RepositoryBundleImplementation {
  compose(input: RepositoryBundleComposeInput & { readonly services: RepositoryBundleServices }): RepositoryBundleComposeResult | Promise<RepositoryBundleComposeResult>;
  decompose(input: RepositoryBundleDecomposeInput & { readonly services: RepositoryBundleServices }): RepositoryBundleDecomposeResult | Promise<RepositoryBundleDecomposeResult>;
}
export function artifactReference(input: { uri: string; digest: string; size: number; mediaType?: string; manifestDigest?: string }): RepositoryArtifactReference;
export function createRepositoryBundleCodec(provider: RepositoryBundleProvider): RepositoryBundleCodec;
export function createRepositoryBundleProvider(services: RepositoryBundleServices | RepositoryBundleServiceFactory, implementation: RepositoryBundleImplementation): RepositoryBundleProvider & { readonly services?: RepositoryBundleServices };
export const repositoryBundleContract: DataPackContract & { readonly kind: typeof repositoryProviderBundleKind; readonly materializedSlots: 'transform' };
