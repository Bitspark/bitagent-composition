import type { Sha256 } from '../../data/types.js';
import type { ArchiveEntry, ArchiveLimits } from '../zip-format.js';
export type { ArchiveEntry, ArchiveLimits } from '../zip-format.js';
export { BundleOperationError, genericBundleArchiveForm, digestBytes, bytesOf, writeZip, parseZip, archiveLimits, safeArchivePath, safeSymlinkTarget, readArchiveBytes, extractEntries } from '../zip-format.js';
export function verifyArchiveEntries(entries: readonly ArchiveEntry[], expected?: { readonly lockDigest?: Sha256; readonly manifestDigest?: Sha256; readonly rootDirectory?: string }): { readonly manifest: unknown; readonly lock: unknown; readonly manifestEntry: ArchiveEntry; readonly lockEntry: ArchiveEntry; readonly rootDirectory: string; readonly manifestDigest: Sha256; readonly lockDigest: Sha256 };
