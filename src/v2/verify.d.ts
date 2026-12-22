import type { BundleManifestV2 } from './registry.js';
export interface BundleManifestEntryV2 { readonly bytes: Uint8Array; readonly executable?: boolean; readonly type?: 'file' | 'symlink'; readonly target?: string }
export function verifyBundleManifestV2(manifest: BundleManifestV2, entries: ReadonlyMap<string, BundleManifestEntryV2> | Readonly<Record<string, BundleManifestEntryV2>>): BundleManifestV2;
export const verifyTreeV2: typeof verifyBundleManifestV2;
export interface BundleMaterializedTreeV2Result { readonly ok: true; readonly form: 'bitspark.bundle-manifest/2'; readonly root: string; readonly manifestPath: string; readonly files: number; readonly inputs: number; readonly manifest: BundleManifestV2 }
export function verifyMaterializedTreeV2(options: { treePath: string }): BundleMaterializedTreeV2Result;
