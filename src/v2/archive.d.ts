import type { BundleDeclarationV2, BundleMaterializedV2, BundleLockV2, BundleManifestV2, RegisteredDataPackRegistry } from './registry.js';
import type { BundleStepV2 } from './steps.js';
export const bundleArchiveV2Form: 'bitspark.bundle-archive/2';
export type BundleProducerPathV2 = readonly (string | number)[];
export interface BundleArchiveFileV2 { readonly path: string; readonly bytes: Uint8Array; readonly producer: BundleProducerPathV2; readonly type?: 'file' | 'symlink'; readonly executable?: boolean; readonly target?: string }
export interface BundleV2ArchiveResult { readonly archivePath: string; readonly bundleDigest: string; readonly bytes: number; readonly declaration: BundleDeclarationV2; readonly materialized: BundleMaterializedV2; readonly lock: BundleLockV2; readonly manifest: BundleManifestV2 }
export function composeBundleV2Archive(options: { declaration: BundleDeclarationV2; registry: RegisteredDataPackRegistry; files?: readonly BundleArchiveFileV2[]; steps?: readonly BundleStepV2[]; outDirectory?: string; archiveName?: string; sourceDateEpoch?: number; preArchive?: (value: unknown) => void | Promise<void>; postArchive?: (value: BundleV2ArchiveResult) => void | Promise<void> }): Promise<BundleV2ArchiveResult>;
export function verifyBundleV2Archive(options: { archivePath: string; into?: string; expectedBundleDigest?: string }): { readonly archivePath: string; readonly bundleDigest: string; readonly bytes: number; readonly declaration: BundleDeclarationV2; readonly manifest: BundleManifestV2; readonly files: readonly unknown[]; readonly into?: string };
