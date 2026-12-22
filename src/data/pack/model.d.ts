import type { BundleJsonValue, Sha256 } from '../types.js';
export type { BundleJsonValue, Sha256 } from '../types.js';

export type BundleFact = readonly [name: string, value: BundleJsonValue];
export type SlotMap<P> = Readonly<Record<string, readonly P[]>>;
export type PortOrder = 'ordered' | 'set' | 'multiset';
export type IdentityRule =
  | { readonly kind: 'fact'; readonly name: string; readonly normalize?: 'none' | 'path' | 'string' | 'package' | 'digest' | 'lowercase' }
  | { readonly kind: 'digest' };
export interface SlotRule {
  readonly min: number;
  readonly max: number | 'many';
  readonly ordering: PortOrder;
  readonly identity?: IdentityRule;
  readonly expectedKinds?: readonly string[];
}
export interface KindSlotSchema {
  readonly ports: Readonly<Record<string, SlotRule>>;
  readonly unknownPorts: 'reject' | 'allow';
  readonly unknownPortRule?: SlotRule;
  readonly slotNameNormalization?: 'none' | 'path' | 'string' | 'package' | 'digest' | 'lowercase';
}
export interface DataPackContract {
  readonly form: 'bitspark.bundle-kind-contract/1';
  readonly kind: string;
  readonly logical: KindSlotSchema;
  readonly materialized: KindSlotSchema;
  readonly slotMode?: 'preserve' | 'augment' | 'replace';
}
export type BundleSlotSchemaResolver =
  | KindSlotSchema
  | DataPackContract
  | Readonly<Record<string, KindSlotSchema | DataPackContract>>
  | ((kind: string) => KindSlotSchema | DataPackContract | undefined);
export interface BundleDeclaration { kind: string; facts: readonly BundleFact[]; slots: SlotMap<BundleDeclaration> }
export interface DataPackDeclaration { kind: string; facts: readonly BundleFact[]; slots: SlotMap<DataPackDeclaration> }
export interface DataPackMaterialization { kind: string; facts: readonly BundleFact[]; slots: SlotMap<DataPackMaterialization> }

export function validateBundleDeclaration(value: unknown, schema?: BundleSlotSchemaResolver, phase?: 'logical' | 'materialized'): BundleDeclaration;
export function canonicalizeBundleDeclaration(value: unknown, schema?: BundleSlotSchemaResolver, phase?: 'logical' | 'materialized'): BundleDeclaration;
export function validateKindSlotSchema(value: unknown): KindSlotSchema;
export function validateDataPackContract(value: unknown, expectedKind?: string): DataPackContract;
export function canonicalizeBundleSlots(value: unknown, kind: string, schema?: BundleSlotSchemaResolver): SlotMap<BundleDeclaration>;
export function canonicalizeBundleFacts(value: unknown): readonly BundleFact[];
export function digestBundleDeclaration(declaration: BundleDeclaration, schema?: BundleSlotSchemaResolver, phase?: 'logical' | 'materialized'): Sha256;
export function createBundleDeclaration(input: BundleDeclaration): BundleDeclaration;
