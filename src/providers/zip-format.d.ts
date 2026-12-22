import type { Sha256 } from '../data/types.js';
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
export interface ArchiveWriteOptions extends ArchiveLimits {
  readonly compression?: 'deflate' | 'store';
}
export { BundleOperationError } from './archive-errors.js';
export const genericBundleArchiveForm: 'bitspark.bundle-archive/1';
export function digestBytes(bytes: Uint8Array): Sha256;
export function bytesOf(value: unknown): Uint8Array;
export function compareUtf16(left: string, right: string): number;
export function asArchivePath(value: string): string;
export function writeZip(entries: readonly ArchiveEntry[], sourceDateEpoch?: number, options?: ArchiveWriteOptions): Uint8Array;
export function parseZip(bytes: Uint8Array, options?: ArchiveLimits): ArchiveEntry[];
export function archiveLimits(options?: ArchiveLimits): Required<ArchiveLimits>;
export function safeArchivePath(value: string): string;
export function safeSymlinkTarget(value: string, field?: string): string;
export function readArchiveBytes(archivePath: string, maxArchiveBytes?: number): Uint8Array;
export function extractEntries(entries: readonly ArchiveEntry[], into: string): void;
