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
export interface DataPackCacheStore {
  get(key: string): Awaitable<DataPackDeclaration | DataPackMaterialization | undefined>;
  set(key: string, value: DataPackDeclaration | DataPackMaterialization): Awaitable<void>;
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
