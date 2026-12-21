import type { DataPackContract, LogicalPack, MaterializedPack, Sha256 } from '../data/model.js';
import type { Awaitable } from './types.js';
import type { DataPackCodec } from './codec.js';
import type { OperationScope, RegistryOptions, ManagedScope, OperationScopeFactory } from './scope.js';

export interface DataPackRegistrySurface {
  register<CCompose = unknown, CDecompose = unknown>(kind: string, codec: DataPackCodec<CCompose, CDecompose>, contract: DataPackContract): void | this;
  compose(pack: LogicalPack, options?: RegistryOptions): Promise<MaterializedPack>;
  decompose(pack: MaterializedPack, options?: RegistryOptions): Promise<LogicalPack>;
  withOperation<T>(work: (scope: OperationScope) => Awaitable<T>, options?: RegistryOptions): Promise<T>;
  composeInScope(pack: LogicalPack, scope: ManagedScope): Promise<MaterializedPack>;
  decomposeInScope(pack: MaterializedPack, scope: ManagedScope): Promise<LogicalPack>;
  canonicalize(pack: LogicalPack | MaterializedPack, phase: 'logical' | 'materialized'): LogicalPack | MaterializedPack;
  hash(pack: LogicalPack | MaterializedPack, phase: 'logical' | 'materialized'): Sha256;
}

export interface DataPackRegistryOptions extends RegistryOptions { readonly scopeFactory?: OperationScopeFactory; readonly operationScopeFactory?: OperationScopeFactory }

export class DataPackRegistry implements DataPackRegistrySurface {
  constructor(options?: DataPackRegistryOptions);
  register<CCompose = unknown, CDecompose = unknown>(kind: string, codec: DataPackCodec<CCompose, CDecompose>, contract: DataPackContract): this;
  compose(pack: LogicalPack, options?: RegistryOptions): Promise<MaterializedPack>;
  decompose(pack: MaterializedPack, options?: RegistryOptions): Promise<LogicalPack>;
  withOperation<T>(work: (scope: OperationScope) => Awaitable<T>, options?: RegistryOptions): Promise<T>;
  composeInScope(pack: LogicalPack, scope: ManagedScope): Promise<MaterializedPack>;
  decomposeInScope(pack: MaterializedPack, scope: ManagedScope): Promise<LogicalPack>;
  canonicalize(pack: LogicalPack | MaterializedPack, phase: 'logical' | 'materialized'): LogicalPack | MaterializedPack;
  hash(pack: LogicalPack | MaterializedPack, phase: 'logical' | 'materialized'): Sha256;
  close(): void;
}
