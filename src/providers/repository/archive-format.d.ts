import type { Sha256 } from '../../data/model.js';

export interface ArchiveEntry {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly type?: 'file' | 'symlink';
  readonly linkTarget?: string;
  readonly executable?: boolean;
}

export interface ArchiveLimits {
  readonly maxArchiveBytes?: number;
  readonly maxEntries?: number;
  readonly maxEntryBytes?: number;
  readonly maxTotalBytes?: number;
  readonly maxPathBytes?: number;
}

export const genericBundleArchiveForm: 'bitspark.bundle-archive/1';
export class BundleOperationError extends Error { readonly code: string; readonly details?: unknown }
export function writeZip(entries: readonly ArchiveEntry[], sourceDateEpoch?: number, options?: ArchiveLimits): Uint8Array;
export function parseZip(bytes: Uint8Array, options?: ArchiveLimits): ArchiveEntry[];
export function verifyArchiveEntries(entries: readonly ArchiveEntry[], expected?: { readonly lockDigest?: Sha256; readonly manifestDigest?: Sha256; readonly rootDirectory?: string }): { readonly manifest: unknown; readonly lock: unknown; readonly manifestDigest: Sha256; readonly lockDigest: Sha256 };
export function extractEntries(entries: readonly ArchiveEntry[], into: string): void;