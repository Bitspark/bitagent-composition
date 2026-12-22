export interface BundleStepV2 {
  readonly name: string;
  readonly kind: string;
  readonly evidence?: {
    /** used, not-used, or unknown when the provider cannot determine credential use */
    readonly credential: 'used' | 'not-used' | 'unknown';
    /** Address observation and values. */
    readonly addresses: { readonly status: 'known' | 'unknown'; readonly values: readonly string[] };
  };
}

export function normalizeBundleSteps(value?: readonly BundleStepV2[], options?: { readonly knownKinds?: ReadonlySet<string> }): readonly BundleStepV2[];

