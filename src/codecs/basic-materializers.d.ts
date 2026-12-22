import type { BundleRegistry, DataPackKind } from '../providers/bundle-registry.js';
export const FILE_BUNDLE_KIND: 'bitspark.bundle.file/1';
export const DIRECTORY_BUNDLE_KIND: 'bitspark.bundle.directory/1';
export const fileBundleComposer: DataPackKind;
export const directoryBundleComposer: DataPackKind;
export function registerBasicComposers(registry: BundleRegistry): BundleRegistry;
