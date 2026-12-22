import type { BundleFact, DataPackContract, DataPackDeclaration, DataPackMaterialization, SlotMap } from '../data/pack/model.js';
import type { Awaitable } from './types.js';
import type { ContextScope } from './scope.js';

export interface ComposeNode {
  readonly kind: string;
  readonly facts: readonly BundleFact[];
  readonly slots: SlotMap<DataPackMaterialization>;
}

export interface DecomposeNode {
  readonly kind: string;
  readonly facts: readonly BundleFact[];
  readonly slots: SlotMap<DataPackDeclaration>;
}

export interface NodeMetadata {
  readonly operation: 'compose' | 'decompose';
  readonly path: readonly (string | number)[];
  readonly signal: AbortSignal;
}

export interface DataPackCodec<CCompose = unknown, CDecompose = unknown> {
  createComposeContext(scope: ContextScope, meta: NodeMetadata): CCompose;
  compose(node: ComposeNode, context: CCompose, meta: NodeMetadata): Awaitable<DataPackMaterialization>;
  createDecomposeContext(scope: ContextScope, meta: NodeMetadata): CDecompose;
  decompose(node: DecomposeNode, context: CDecompose, meta: NodeMetadata): Awaitable<DataPackDeclaration>;
}

export interface DataPackRegistration<CCompose = unknown, CDecompose = unknown> {
  readonly codec: DataPackCodec<CCompose, CDecompose>;
  readonly contract: DataPackContract;
}
