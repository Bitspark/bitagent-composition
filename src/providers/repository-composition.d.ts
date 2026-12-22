import type { BundleRequest, BundleResult, BundleManifest, CompositionLock, CompositionSources, VerifiedBundleContract } from '../data/composition/model.js';
import type { Sha256 } from '../data/types.js';
import type { BundleRegistrySurface } from './bundle-registry.js';
export { BundleOperationError, genericBundleArchiveForm, composeBundleDeclaration, extractBundleArchive, decomposeBundleArchive } from './archive-composition.js';
export { writeZip, parseZip } from './repository/archive-format.js';
export { verifyMaterializedTree } from './repository/tree-verification.js';
export function composeBundle(input: { request: BundleRequest; sources: CompositionSources; outDirectory: string; signal?: AbortSignal }): Promise<{ archivePath: string; resultPath: string; result: BundleResult; manifest: BundleManifest; lockDigest: Sha256; requestDigest: Sha256 }>;
export function verifyArchiveFile(input: { archivePath: string; into: string; expectedBundleDigest?: Sha256; expectedLockDigest?: Sha256; expectedManifestDigest?: Sha256; expectedRootDirectory?: string; maxArchiveBytes?: number }): { proof: VerifiedBundleContract; manifest: BundleManifest; lock: CompositionLock; archivePath: string; into: string; bytes: number };
