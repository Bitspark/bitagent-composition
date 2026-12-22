import type { DataPackCodec, DataPackRegistryOptions } from '../spi/datapack.js';
import type { BundleStepV2 } from './steps.js';
import type { DataPackContract, BundleFact, DataPackDeclaration, DataPackMaterialization, SlotMap, Sha256 } from '../data/pack/model.js';
import type { Awaitable } from '../spi/types.js';
import type { OperationScope, RegistryOptions } from '../spi/scope.js';

export const bundleDeclarationV2Form: 'bitspark.bundle-declaration/2';
export const bundleMaterializedV2Form: 'bitspark.bundle-materialized/2';
export const bundleKindRegistrationV2Form: 'bitspark.bundle-kind-registration/2';
export const bundleLockV2Form: 'bitspark.bundle-lock/2';
export const bundleManifestV2Form: 'bitspark.bundle-manifest/2';

export interface V2InterfaceIdentity { readonly name: string; readonly version: string; readonly digest?: Sha256 }
export interface BundleKindRegistrationV2 {
  readonly form: 'bitspark.bundle-kind-registration/2';
  readonly name: string;
  readonly version: string;
  readonly digest: Sha256;
  readonly contract: V2InterfaceIdentity;
  readonly capabilities: readonly V2InterfaceIdentity[];
}
export interface BundleDeclarationV2 { readonly form: 'bitspark.bundle-declaration/2'; readonly kind: string; readonly facts: readonly BundleFact[]; readonly slots: SlotMap<BundleDeclarationV2> }
export interface BundleMaterializedV2 { readonly form: 'bitspark.bundle-materialized/2'; readonly kind: string; readonly facts: readonly BundleFact[]; readonly slots: SlotMap<BundleMaterializedV2> }
export interface BundleLockV2 { readonly form: 'bitspark.bundle-lock/2'; readonly root: Sha256; readonly kinds: readonly Pick<BundleKindRegistrationV2, 'name' | 'version' | 'digest'>[]; readonly digest: Sha256 }
export type BundleFileOriginV2 = { readonly type: 'committed'; readonly pick: string; readonly commit: string; readonly blob: string } | { readonly type: 'step'; readonly name: string; readonly kind: string };
export type BundleFileRoleV2 = 'input' | 'output';
export interface BundleManifestFileV2 { readonly path: string; readonly size: number; readonly sha256: Sha256; readonly kind: string; readonly producer: { readonly kind: string; readonly path: readonly (string | number)[] }; readonly origin: BundleFileOriginV2; readonly role: BundleFileRoleV2; readonly type: 'file' | 'symlink'; readonly executable: boolean; readonly target?: string }
export interface BundlePackageV2 { readonly address: string; readonly name: string; readonly version: string; readonly integrity: string; readonly files: readonly string[] }
export interface BundleManifestV2 { readonly form: 'bitspark.bundle-manifest/2'; readonly root: Sha256; readonly lockDigest: Sha256; readonly kinds: readonly Pick<BundleKindRegistrationV2, 'name' | 'version' | 'digest'>[]; readonly files: readonly BundleManifestFileV2[]; readonly inputs?: readonly BundleManifestFileV2[]; readonly packages?: readonly BundlePackageV2[]; readonly entrypoints?: readonly unknown[]; readonly commands?: readonly unknown[]; readonly steps?: readonly BundleStepV2[]; readonly requirements?: object; readonly metadata?: object }
export interface BundleManifestOptions { readonly root: BundleDeclarationV2 | BundleMaterializedV2 | Sha256; readonly lock: BundleLockV2; readonly files?: readonly BundleManifestFileV2[]; readonly outputs?: readonly BundleManifestFileV2[]; readonly inputs?: readonly BundleManifestFileV2[]; readonly packages?: readonly BundlePackageV2[]; readonly entrypoints?: readonly unknown[]; readonly commands?: readonly unknown[]; readonly steps?: readonly BundleStepV2[]; readonly requirements?: object; readonly metadata?: object }

export class RegisteredDataPackRegistry {
  constructor(options?: DataPackRegistryOptions);
  register(registration: BundleKindRegistrationV2, codec: DataPackCodec, contract: DataPackContract): this;
  registerExtension(extension: { readonly kinds: readonly { readonly kind: string; readonly version: string; readonly digest: Sha256 }[]; readonly register: (registry: RegisteredDataPackRegistry) => void | Promise<void> }): Promise<this>;
  readonly registrations: readonly BundleKindRegistrationV2[];
  canonicalize(pack: BundleDeclarationV2, phase?: 'logical'): BundleDeclarationV2;
  canonicalize(pack: BundleMaterializedV2, phase: 'materialized'): BundleMaterializedV2;
  hash(pack: BundleDeclarationV2 | BundleMaterializedV2, phase?: 'logical' | 'materialized'): Sha256;
  recipeHash(pack: BundleDeclarationV2): Sha256;
  compose(pack: BundleDeclarationV2, options?: RegistryOptions): Promise<BundleMaterializedV2>;
  decompose(pack: BundleMaterializedV2, options?: RegistryOptions): Promise<BundleDeclarationV2>;
  withOperation<T>(callback: (scope: OperationScope) => Awaitable<T>, options?: RegistryOptions): Promise<T>;
  createLock(root: BundleDeclarationV2): BundleLockV2;
  createManifest(options: BundleManifestOptions): BundleManifestV2;
  close(): void;
}
export const DataPackV2Error: typeof import('../core/registry.js').DataPackError;
