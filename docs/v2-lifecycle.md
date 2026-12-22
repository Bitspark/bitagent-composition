# Registered lifecycle kinds

Version two does not own a closed install, build, or test implementation. A
consumer registers a kind for each operation it needs and supplies the
implementation through the `DataPackCodec` SPI.

```ts
type LifecycleExecutionInput = {
  node: ComposeNode | DecomposeNode;
  context: LifecycleContext;
  meta: NodeMetadata;
  operation: string;
  phase: 'compose' | 'decompose';
};

type LifecycleStepCodecOptions = {
  operation: string;
  run?: (input: LifecycleExecutionInput) => MaterializedPack | void | Promise<MaterializedPack | void>;
  decompose?: (input: LifecycleExecutionInput) => LogicalPack | void | Promise<LogicalPack | void>;
};
```

`lifecycleDeclaration(kind, operation, facts, slots)` stores the operation as
the reserved `operation` fact. The registry checks that fact against the
registered kind before invoking consumer code. Child packs are recursively
materialized before the parent step runs and are preserved in the result.

An implementation can be handed to the kind through an operation-scoped
capability instead of closing over a service:

```js
const registry = new RegisteredDataPackRegistry({
  capabilityBindings: [{
    capability: lifecycleExecutionCapability,
    acquire: () => ({ run: ({ operation, node }) => runConsumerStep(operation, node) }),
  }],
});

registerLifecycleStep(registry, {
  kind: 'consumer.install/2',
  operation: 'install',
  digest: 'sha256:<implementation-digest>',
});
```

The operation names `install`, `build`, and `test` are convenience constants.
The SPI accepts additional consumer-defined operations without changing the
registry.

## Shipped repository command records

The shipped repository adapter records every command it executes in the v2
manifest's `commands` array. Records use the stable name
`<pick-id>/build/<target>` or `<pick-id>/test/<target>` and include the target,
argv, status, exit code, duration, output digests, declared requirements, and
the limits used for the run. The limits include the request timeout when one
was supplied, the stdout and stderr byte caps, and the effective network
policy. A missing timeout is recorded as `null`, which means no time limit was
requested.

The adapter also records the package name and version under
`manifest.metadata.tool`, and aggregates target `requires.facts` and
`requires.needs` under `manifest.requirements`. These records describe what
the shipped adapter observed and enforced. They do not contain environment
variables or credential values.
