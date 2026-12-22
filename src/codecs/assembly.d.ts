import type { BundleRegistry, BundleInput, BundleDecomposition, DataPackKind } from '../providers/bundle-registry.js';
export const bundleAssemblyKind: 'bitspark.bundle-assembly/1';
export const bundleAssemblyManifestForm: 'bitspark.bundle-assembly-manifest/v2';
export const bundleAssemblyComposer: DataPackKind;
export function registerBundleAssembly(registry: Pick<BundleRegistry, 'register'>): BundleRegistry;
export function decomposeBundleAssembly(input: BundleInput | Pick<import('../providers/bundle-registry.js').BundleHandle, 'path' | 'facts'>): Promise<BundleDecomposition>;
