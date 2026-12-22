import type { BundleFact, DataPackContract, DataPackDeclaration, DataPackMaterialization, SlotMap, Sha256 } from '../data/pack/model.js';
import type { DataPackCodec, NodeMetadata } from '../spi/codec.js';
import type { Capability } from '../spi/datapack.js';
import type { RegisteredDataPackRegistry } from './registry.js';

export const lifecycleStepForm: 'bitspark.lifecycle-step/2';
export const lifecycleExecutionCapability: Capability<LifecycleRunner>;
export const lifecycleOperations: Readonly<{ install: 'install'; build: 'build'; test: 'test' }>;

export interface LifecycleContext {
  readonly operation: string;
  readonly signal: AbortSignal;
  readonly path: readonly (string | number)[];
  readonly acquire: <T>(capability: Capability<T>) => T;
  readonly fork: (path: readonly (string | number)[]) => LifecycleContext;
  readonly defer: (cleanup: (outcome: unknown) => void | Promise<void>) => void;
  readonly scope: unknown;
  readonly meta: NodeMetadata;
}
export interface LifecycleRunner {
  run(input: { readonly node: DataPackDeclaration | DataPackMaterialization; readonly context: LifecycleContext; readonly meta: NodeMetadata; readonly operation: string; readonly phase: 'compose' | 'decompose' }): DataPackMaterialization | DataPackDeclaration | void | Promise<DataPackMaterialization | DataPackDeclaration | void>;
}
export interface LifecycleExecutionInput {
  readonly node: DataPackDeclaration | DataPackMaterialization;
  readonly context: LifecycleContext;
  readonly meta: NodeMetadata;
  readonly operation: string;
  readonly phase: 'compose' | 'decompose';
}
export interface LifecycleStepCodecOptions {
  readonly operation: string;
  readonly run?: (input: LifecycleExecutionInput) => DataPackMaterialization | void | Promise<DataPackMaterialization | void>;
  readonly decompose?: (input: LifecycleExecutionInput) => DataPackDeclaration | void | Promise<DataPackDeclaration | void>;
  readonly capabilityToken?: Capability<LifecycleRunner>;
}
export interface LifecycleRegistrationOptions {
  readonly kind: string;
  readonly version?: string;
  readonly digest: Sha256;
  readonly contract?: { readonly name: string; readonly version: string; readonly digest?: Sha256 };
  readonly capabilities?: readonly { readonly name: string; readonly version: string; readonly digest?: Sha256 }[];
}
export interface LifecycleStepDefinition extends LifecycleRegistrationOptions, LifecycleStepCodecOptions {}

export function lifecycleDeclaration(kind: string, operation: string, facts?: readonly BundleFact[], slots?: SlotMap<DataPackDeclaration>): DataPackDeclaration & { readonly form: 'bitspark.bundle-declaration/2' };
export function lifecycleStepContract(kind: string): DataPackContract;
export function createLifecycleStepCodec(options: LifecycleStepCodecOptions): DataPackCodec<LifecycleContext, LifecycleContext>;
export function lifecycleRegistration(options: LifecycleRegistrationOptions): { readonly form: 'bitspark.bundle-kind-registration/2'; readonly name: string; readonly version: string; readonly digest: Sha256; readonly contract: { readonly name: string; readonly version: string; readonly digest?: Sha256 }; readonly capabilities: readonly { readonly name: string; readonly version: string; readonly digest?: Sha256 }[] };
export function registerLifecycleStep(registry: RegisteredDataPackRegistry, definition: LifecycleStepDefinition): RegisteredDataPackRegistry;
export function registerLifecycleSteps(registry: RegisteredDataPackRegistry, definitions: readonly LifecycleStepDefinition[]): RegisteredDataPackRegistry;
