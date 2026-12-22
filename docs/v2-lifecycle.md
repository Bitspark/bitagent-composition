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
