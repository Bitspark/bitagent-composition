export interface GitReader {
  git(root: string, args: readonly string[], encoding?: string): string | Uint8Array;
  canonicalFolder(root: string): string;
  gitWorktreeRoot(root: string): string;
  gitHead(root: string): string;
  gitBlob(root: string, relative: string): Uint8Array;
}
export function createGitReader(options: { fail: (code: string, message: string, details?: unknown) => never; maxBuffer?: number; blobMaxBuffer?: number; commitPattern?: RegExp }): GitReader;