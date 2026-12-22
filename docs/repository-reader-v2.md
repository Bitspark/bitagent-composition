# Repository reader kind v2

The v2 repository reader is an operation-scoped capability. The registry binds
one implementation for an operation and a registered codec consumes it. The
codec has no Git, checkout, filesystem, or network dependency.

```ts
export interface RepositoryReader {
  read(request: {
    repository: string;
    commit: string;
    subdirectory?: string;
    signal: AbortSignal;
  }): Promise<{
    facts: readonly BundleFact[];
    slots: SlotMap<DataPackMaterialization>;
  }>;
}

export const repositoryReaderCapability: Capability<RepositoryReader>;
```

A consumer can register `bitspark.repository.reader/2` with
`createRepositoryReaderCodec()` and bind its own reader through
`capabilityBindings`. The codec derives `repository`, `commit`, and optional
`subdirectory` from the declaration facts, passes the operation signal to the
reader, and rejects a result that changes any declared identity fact. Reader
metadata and recursive slots remain provider-owned data.

The `commit` value is an opaque revision selected by the consumer's source
authority. A Git implementation may require a full SHA-1, while another source
provider may use a different revision syntax. The generic kind does not choose
or validate a source technology.
