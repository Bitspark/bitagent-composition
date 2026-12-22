import type { Awaitable } from '../../spi/types.js';
import type { RepositoryArtifactReference } from '../../codecs/repository-bundle-provider.js';

export interface RepositoryFileEntry { readonly path: string; readonly bytes: Uint8Array; readonly executable?: boolean; readonly type?: 'file' | 'symlink'; readonly target?: string }
export interface RepositoryGitCapabilities { worktreeRoot(root: string, options?: { readonly signal?: AbortSignal }): Awaitable<string>; head(root: string, options?: { readonly signal?: AbortSignal }): Awaitable<string>; trackedFiles(root: string, options?: { readonly subdirectory?: string; readonly signal?: AbortSignal }): Awaitable<readonly RepositoryFileEntry[]>; hasDirtyWorktree(root: string, options?: { readonly signal?: AbortSignal }): Awaitable<boolean>; treeDigest?(root: string, options?: { readonly subdirectory?: string; readonly signal?: AbortSignal }): Awaitable<string> }
export interface RepositoryWorkspace { readonly path: string; cleanup(): Awaitable<void> }
export interface RepositoryWorkspaceCapabilities { create(options?: { readonly sourceRoot?: string; readonly signal?: AbortSignal }): Awaitable<RepositoryWorkspace> }
export interface RepositoryCommandResult { readonly exitCode: number | null; readonly signal?: string; readonly stdout: Uint8Array; readonly stderr: Uint8Array; readonly durationMs?: number }
export interface RepositoryCommandCapabilities { run(command: readonly string[], options: { readonly cwd: string; readonly env?: Readonly<Record<string, string | undefined>>; readonly signal?: AbortSignal; readonly timeoutMs?: number }): Promise<RepositoryCommandResult> }
export interface RepositoryArchiveWriteResult { readonly artifact: RepositoryArtifactReference }
export interface RepositoryArchiveCapabilities { write(entries: readonly RepositoryFileEntry[], options?: { readonly sourceDateEpoch?: number; readonly signal?: AbortSignal }): Promise<RepositoryArchiveWriteResult>; read(artifact: RepositoryArtifactReference, options?: { readonly signal?: AbortSignal }): Promise<Uint8Array>; verify(artifact: RepositoryArtifactReference, options?: { readonly signal?: AbortSignal }): Promise<void> }
export interface RepositoryArtifactCapabilities { put(bytes: Uint8Array, metadata?: { readonly uri?: string; readonly mediaType?: string; readonly manifestDigest?: string; readonly signal?: AbortSignal }): Promise<RepositoryArtifactReference>; resolve(artifact: RepositoryArtifactReference, options?: { readonly signal?: AbortSignal }): Promise<Uint8Array> }
/** Services a repository kind acquires from the operation-scoped provider. */
export interface RepositoryCapabilities { readonly git: RepositoryGitCapabilities; readonly workspaces: RepositoryWorkspaceCapabilities; readonly commands: RepositoryCommandCapabilities; readonly archives: RepositoryArchiveCapabilities; readonly artifacts: RepositoryArtifactCapabilities }
export const repositoryCapabilityRequirements: Readonly<Record<keyof RepositoryCapabilities, readonly string[]>>;
export function validateRepositoryCapabilities(services: RepositoryCapabilities): RepositoryCapabilities;
