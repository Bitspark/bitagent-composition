# Bundle assembly composer

`bitspark.bundle-assembly/1` is a generic registered kind for assembling
already-materialized child bundles. It copies each named port into a directory
with the same name and writes `bundle-manifest.json` at the root. Each port is
an ordered list, and every child in the list is merged into that directory. The optional
`manifestPath` fact changes that path. The optional boolean `includeFacts` fact
controls whether child result facts are included in each manifest entry.

```js
import { BundleRegistry, registerBundleAssembly } from '@bitspark/bitagent-composition';

const registry = new BundleRegistry();
registerBundleAssembly(registry);
const bundle = await registry.compose({
  kind: 'bitspark.bundle-assembly/1',
  facts: [],
  slots: {
    runtime: [{
      kind: 'some.runtime/1',
      facts: [],
      slots: {},
    }],
  },
});
```

The implementation receives recursive `DataPackMaterialization` slots, a
`BundleNodeMetadata` value, and writes through the kind's
`DataPackContext<BundleOutput>` capability. Its v2 assembly manifest stores an
array of entries for every port. It does not read the host filesystem, invoke
processes, or access a network. Repository and package behavior belongs in
independently owned kinds with their own input and authority contracts.
