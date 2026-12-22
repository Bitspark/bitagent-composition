# Version 2 step evidence

Each ordered `manifest.steps` record may carry provider-neutral access evidence.
The registry records only whether a credential was used and the addresses the
step reached. Credential values are never part of a declaration, manifest, or
archive.

```ts
type BundleStepV2 = {
  readonly name: string;
  readonly kind: string;
  readonly evidence: {
    readonly credential: 'used' | 'not-used' | 'unknown';
    readonly addresses: { readonly status: 'known' | 'unknown'; readonly values: readonly string[] };
  };
};
```

`addresses.status: unknown` means the provider could not determine the reached
addresses. A known empty `values` array means it knows that no address was
reached. The registry sorts and deduplicates known addresses. Omitting evidence
normalizes to an explicit unknown credential and address observation.

The step implementation supplies this evidence to the registry. The registry
validates and canonicalizes it, while archive readers can inspect it without
loading the implementation or receiving credentials.
