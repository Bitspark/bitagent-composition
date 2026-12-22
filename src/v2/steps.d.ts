export interface BundleStepV2 {
  readonly name: string;
  readonly kind: string;
}

export function normalizeBundleSteps(value?: readonly BundleStepV2[], options?: { readonly knownKinds?: ReadonlySet<string> }): readonly BundleStepV2[];

