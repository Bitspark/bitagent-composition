# Bundle decomposition

Forward composers and inverse decomposers receive per-kind contexts. The
registry traverses child ports in both directions and keeps physical storage
inside its operation scope.

```ts
type SlotMap<P> = Readonly<Record<string, readonly P[]>>;

type DataPackMaterialization = {
  readonly kind: string;
  readonly facts: readonly BundleFact[];
  readonly slots: SlotMap<DataPackMaterialization>;
};

type DataPackDeclaration = {
  readonly kind: string;
  readonly facts: readonly BundleFact[];
  readonly slots: SlotMap<DataPackDeclaration>;
};

type DataPackContext<T> = {
  context(): T;
  newContext(segment: string): DataPackContext<T>;
};

type BundleNodeMetadata = {
  readonly operation: 'compose' | 'decompose';
  readonly path: readonly (string | number)[];
  readonly signal: AbortSignal;
};

type DataPackKind<C = BundleOutput, D = BundleInput> = {
  compose(
    pack: { kind: string; facts: readonly BundleFact[]; slots: SlotMap<DataPackMaterialization> },
    context: DataPackContext<C>,
    metadata: BundleNodeMetadata,
  ): DataPackMaterialization | Promise<DataPackMaterialization>;
  decompose?(
    pack: { kind: string; facts: readonly BundleFact[]; slots: SlotMap<DataPackDeclaration> },
    context: DataPackContext<D>,
    metadata: BundleNodeMetadata,
  ): DataPackDeclaration | Promise<DataPackDeclaration>;
};
```

`DataPackMaterialization` is recursive and serializable. A returned `BundleHandle`
adds the registry-owned physical root directory for callers that need to keep
using the materialized result. `BundleHandle.materialized` retains the complete
materialized pack, including transformed child ports. Handles do not enter
declarations or the serializable materialized tree.

The registry recursively composes every child in each named port before it
invokes the parent composer. It recursively decomposes child handles before it
invokes the parent decomposer. Child order within each port is preserved. Kind
schemas may canonicalize set-like ports and enforce cardinality before child
composition begins.

`registry.decompose(handle)` is the inverse for a registry-owned handle.
`registry.decomposePack(pack)` performs the same traversal for a path-free
materialized pack. Both return a path-free logical pack and invoke only the
registered kind decomposers.

The registry owns one operation scope for each public `compose` or `decompose`
call. Context factories receive scoped capabilities and may register cleanup
through that scope. `withOperation` permits several operations to share one
explicit scope. Cleanup runs after successful or failed traversal, and failure
aborts the operation signal.

`BundleInput` remains a read-only capability for inspecting one physical bundle
tree:

```ts
type BundleInput = {
  readonly bundle: Pick<BundleHandle, 'path' | 'facts'>;
  readFile(relativePath: string): Promise<Uint8Array>;
  list(relativePath?: string): Promise<readonly BundleInputEntry[]>;
  child(relativePath: string, facts?: readonly BundleFact[]): BundleInput;
};
```

`createBundleInput(bundle)` rejects traversal, absolute paths, symbolic links,
missing entries, and non-regular files. `decomposeBundleAssembly(input)` reads
the assembly manifest and returns materialized child inputs and their recorded
facts.

The assembly manifest does not contain child declaration kinds. Decomposition
therefore recovers materialized parts and facts, while preserving the boundary
that a declaration kind must be supplied by its owning implementation.
