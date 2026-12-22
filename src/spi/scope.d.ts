import type { Awaitable } from './types.js';

export interface Capability<T = unknown> {
  readonly id: symbol;
  readonly name: string;
  readonly create?: (scope: ManagedScope) => T;
}

/** Provider-owned binding for a capability token in one operation environment. */
export interface CapabilityBinding<T = unknown> {
  readonly capability: Capability<T>;
  readonly acquire: (scope: ManagedScope) => T;
}

export type CapabilityBindings = Iterable<CapabilityBinding<unknown>>;

export interface ContextScope {
  readonly signal: AbortSignal;
  readonly path: readonly (string | number)[];
  acquire<T>(capability: Capability<T>): T;
}

export interface ManagedScope extends ContextScope {
  fork(path: readonly (string | number)[]): ManagedScope;
  defer(cleanup: () => Awaitable<void>): void;
  close(outcome?: unknown): Promise<void>;
}

export interface OperationScope extends ManagedScope {}

export interface RegistryOptions {
  readonly signal?: AbortSignal;
  readonly capabilityBindings?: CapabilityBindings;
  readonly capabilityFingerprint?: string;
  readonly environmentFingerprint?: string;
}
export interface OperationScopeFactory {
  openOperation(options: RegistryOptions): OperationScope;
}

export function capability(name: string): Capability<unknown>;
export function capability<T = unknown>(name: string, create: (scope: ManagedScope) => T): Capability<T>;
