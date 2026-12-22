# Shipped repository provider v2

`createShippedRepositoryProvider` is the package's runnable repository
provider. It is implemented in `src/providers/repository/shipped-v2.mjs` and
is exported through `src/providers/repository/v2.mjs`.

```ts
interface RepositoryV2Provider {
  compose(input: unknown): unknown | Promise<unknown>;
  decompose(input: unknown): unknown | Promise<unknown>;
}

declare function createShippedRepositoryProvider(options: {
  request: object;
  sources: object;
  outDirectory?: string;
  into?: string;
}): RepositoryV2Provider;
```

The provider reads each locked source at its declared commit, copies it into
an operation-scoped workspace, runs the declared build and test targets with
the shipped command runner, and writes the deterministic v2 archive directly
with the shipped ZIP writer. Committed files receive Git commit and blob
origins. Files produced by a target receive step origins. Component packs carry
an `id` fact, so they satisfy the registered repository bundle contract.

Each executed target step also records provider-neutral evidence in the
manifest. This provider has no command tracing or network observation surface,
so it records the explicit `unknown` state for credential use and reached
addresses, regardless of the target's declared secret requirements. Declarations
are inputs to planning and do not become claims about runtime behavior. Secret
values are never copied into the manifest.

The implementation does not import or call the version-one repository
composer or verifier. A consumer can replace this provider or bind a different
reader and lifecycle implementation through the v2 registry contracts.
