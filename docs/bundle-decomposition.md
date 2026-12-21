# Bundle decomposition

Forward composers receive a per-kind `DataPackContext<T>`. An inverse operation
receives a separate read-only `BundleInput` capability through its context.
Constructing the input is explicit, so a decomposer never reaches into the host
filesystem implicitly.

```ts
type BundleHandle = {
  readonly kind: string;
  readonly path: string;
  readonly facts: readonly BundleFact[];
  readonly slots: Readonly<Record<string, BundleHandle>>;
};

type BundleInput = {
  readonly bundle: Pick<BundleHandle, 'path' | 'facts'>;
  readFile(relativePath: string): Promise<Uint8Array>;
  list(relativePath?: string): Promise<readonly BundleInputEntry[]>;
  child(relativePath: string, facts?: readonly BundleFact[]): BundleInput;
};

type DataPackContext<T> = {
  context(): T;
  newContext(segment: string): DataPackContext<T>;
};

type DataPackKind<C = BundleOutput, D = BundleInput> = {
  compose(pack: { kind: string; facts: readonly BundleFact[]; slots: Readonly<Record<string, BundleHandle>> }, context: DataPackContext<C>): BundleMaterialization | Promise<BundleMaterialization>;
  decompose?(pack: { kind: string; facts: readonly BundleFact[]; slots: Readonly<Record<string, DataPack>> }, context: DataPackContext<D>): DataPack | Promise<DataPack>;
};
```

Register a decomposer with the same kind as its composer. The registry recursively
decomposes child handles first, then invokes the parent decomposer with logical
child slots and the registered decompose context factory.

`createBundleInput(bundle)` rejects traversal, absolute paths, symbolic links,
missing entries, and non-regular files. `decomposeBundleAssembly(input)` reads
the assembly manifest and returns the materialized child inputs and their
recorded facts.

The assembly manifest does not contain child declaration kinds. Decomposition
therefore recovers materialized parts and facts, while preserving the boundary
that a declaration kind must be supplied by its owning implementation.
