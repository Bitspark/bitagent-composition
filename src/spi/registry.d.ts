import type { DataPackContract, DataPackDeclaration, DataPackMaterialization, Sha256 } from '../data/pack/model.js';
import type { Awaitable } from './types.js';
import type { DataPackCodec } from './codec.js';
import type { CapabilityBindings, OperationScope, RegistryOptions, ManagedScope, OperationScopeFactory } from './scope.js';

export interface DataPackRegistrySurface {
  register<CCompose = unknown, CDecompose = unknown>(kind: string, codec: DataPackCodec<CCompose, CDecompose>, contract: DataPackContract): void | this;
  compose(pack: DataPackDeclaration, options?: RegistryOptions): Promise<DataPackMaterialization>;
  decompose(pack: DataPackMaterialization, options?: RegistryOptions): Promise<DataPackDeclaration>;
  withOperation<T>(work: (scope: OperationScope) => Awaitable<T>, options?: RegistryOptions): Promise<T>;
  composeInScope(pack: DataPackDeclaration, scope: ManagedScope): Promise<DataPackMaterialization>;
  decomposeInScope(pack: DataPackMaterialization, scope: ManagedScope): Promise<DataPackDeclaration>;
  canonicalize(pack: DataPackDeclaration | DataPackMaterialization, phase: 'logical' | 'materialized'): DataPackDeclaration | DataPackMaterialization;
  hash(pack: DataPackDeclaration | DataPackMaterialization, phase: 'logical' | 'materialized'): Sha256;
}

export type CachePolicy = 'none' | 'operation' | 'session' | 'persistent';
export interface DataPackCacheRecord {
  readonly form: 'bitspark.bundle-cache-record/1';
  readonly phase: 'compose' | 'decompose';
  readonly inputHash: Sha256;
  readonly outputHash: Sha256;
  readonly value: DataPackDeclaration | DataPackMaterialization;
}
export interface DataPackCacheStore {
  get(key: string): Awaitable<DataPackCacheRecord | undefined>;
  set(key: string, value: DataPackCacheRecord): Awaitable<void>;
}
export interface DataPackRegistryOptions extends RegistryOptions {
  readonly scopeFactory?: OperationScopeFactory;
  readonly operationScopeFactory?: OperationScopeFactory;
  readonly capabilityBindings?: CapabilityBindings;
  readonly cachePolicy?: CachePolicy;
  readonly environmentFingerprint?: string;
  readonly codecVersion?: string;
  readonly providerIdentity?: string;
  readonly executionPolicy?: string;
  readonly capabilityFingerprint?: string;
  readonly cacheStore?: DataPackCacheStore;
}

export class DataPackRegistry implements DataPackRegistrySurface {
  constructor(options?: DataPackRegistryOptions);
  register<CCompose = unknown, CDecompose = unknown>(kind: string, codec: DataPackCodec<CCompose, CDecompose>, contract: DataPackContract): this;
  compose(pack: DataPackDeclaration, options?: RegistryOptions): Promise<DataPackMaterialization>;
  decompose(pack: DataPackMaterialization, options?: RegistryOptions): Promise<DataPackDeclaration>;
  withOperation<T>(work: (scope: OperationScope) => Awaitable<T>, options?: RegistryOptions): Promise<T>;
  composeInScope(pack: DataPackDeclaration, scope: ManagedScope): Promise<DataPackMaterialization>;
  decomposeInScope(pack: DataPackMaterialization, scope: ManagedScope): Promise<DataPackDeclaration>;
  canonicalize(pack: DataPackDeclaration | DataPackMaterialization, phase: 'logical' | 'materialized'): DataPackDeclaration | DataPackMaterialization;
  hash(pack: DataPackDeclaration | DataPackMaterialization, phase: 'logical' | 'materialized'): Sha256;
  close(): void;
}
