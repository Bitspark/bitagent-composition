# Bundle assembly materializer

`bitspark.bundle-assembly/1` is a generic registered kind for assembling
already-materialized child bundles. It copies each named slot into a directory
with the same name and writes `bundle-manifest.json` at the root. The optional
`manifestPath` fact changes that path. The optional boolean `includeFacts` fact
controls whether child result facts are included in each manifest entry.

```js
import { BundleRegistry, registerBundleAssembly } from '@bitspark/bitagent-composition';

const registry = new BundleRegistry();
registerBundleAssembly(registry);
const bundle = await registry.bundle({
  kind: 'bitspark.bundle-assembly/1',
  facts: [],
  slots: {
    runtime: {
      kind: 'some.runtime/1',
      facts: [],
      slots: {},
    },
  },
});
```

The implementation receives resolved `Bundle` slots and writes through the
scoped `BundleContext.output` capability. It does not read the host filesystem,
invoke processes, or access a network. Repository and package behavior belongs
in independently owned kinds with their own input and authority contracts.
