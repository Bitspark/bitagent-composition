import type { BundleDeclaration, BundleSlotSchemaResolver } from '../data/pack/model.js';
import type { Sha256 } from '../data/types.js';
import type { BundleHandle, BundleRegistrySurface } from './bundle-registry.js';

export { BundleOperationError } from './archive-errors.js';
export const genericBundleArchiveForm: 'bitspark.bundle-archive/1';
export interface GenericArchiveFile { readonly name: string; readonly bytes: Uint8Array; readonly executable: boolean; readonly type?: 'file' | 'symlink'; readonly linkTarget?: string }
export function digestBytes(bytes: Uint8Array): Sha256;
export function bytesOf(value: unknown): Uint8Array;
export function compareUtf16(left: string, right: string): number;
export function safeArchivePath(value: string): string;
export function ensureUniqueArchiveEntries(entries: readonly GenericArchiveFile[], code?: string): void;
export function archiveLimits(options?: Readonly<Record<string, number>>): Readonly<Record<string, number>>;
export function publishFile(temporary: string, destination: string): void;
export function writePublishedFile(destination: string, bytes: Uint8Array | string): void;
export function collectBundleArchiveEntries(root: string, prefix?: string): GenericArchiveFile[];
export function composeBundleDeclaration(input: { declaration: BundleDeclaration; registry: BundleRegistrySurface; outDirectory?: string; archiveName?: string; sourceDateEpoch?: number }): Promise<{ archivePath: string; bundle: BundleHandle; recipeHash: Sha256; bundleDigest: Sha256; bytes: number }>;
export function readArchiveBytes(archivePath: string, maxArchiveBytes?: number): { archive: string; bytes: Uint8Array; limits: Readonly<Record<string, number>> };
export function extractBundleArchive(input: { archivePath: string; into: string; expectedBundleDigest?: Sha256; expectedRecipeHash?: Sha256; maxArchiveBytes?: number }): { archivePath: string; into: string; declaration: BundleDeclaration; recipeHash: Sha256; bundleDigest: Sha256; bytes: number; files: readonly GenericArchiveFile[] };
export function decomposeBundleArchive(input: { archivePath: string; into: string; registry?: BundleRegistrySurface; verifyAgainstRegistry?: boolean; expectedBundleDigest?: Sha256; expectedRecipeHash?: Sha256; maxArchiveBytes?: number }): Promise<{ archivePath: string; into: string; declaration: BundleDeclaration; recipeHash: Sha256; bundleDigest: Sha256; bytes: number; files: readonly GenericArchiveFile[]; bundle?: BundleHandle }>;

export interface ArchiveLimits { maxArchiveBytes: number; maxEntries: number; maxEntryBytes: number; maxTotalBytes: number; maxPathBytes: number }
export function archiveLimits(options?: Partial<ArchiveLimits>): ArchiveLimits;
export function digestBytes(bytes: Uint8Array): Sha256;
export function bytesOf(value: unknown): Uint8Array;
export function compareUtf16(left: string, right: string): number;
export function safeArchivePath(value: string): string;
export function ensureUniqueArchiveEntries(entries: readonly { name: string }[], code?: string): void;
export function publishFile(temporary: string, destination: string): void;
export function writePublishedFile(destination: string, bytes: Uint8Array): void;
export function collectBundleArchiveEntries(root: string, prefix?: string): readonly { name: string; bytes: Uint8Array; executable: boolean }[];
export function readArchiveBytes(archivePath: string, maxArchiveBytes?: number): { archive: string; bytes: Uint8Array; limits: ArchiveLimits };
