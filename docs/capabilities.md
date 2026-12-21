# Operation capabilities

Capability identity and capability implementation are separate concerns.

Codecs declare a stable token. The registry caller binds that token to a
provider for each operation. The registry owns the operation lifetime, lazy
initialization, one-value-per-token cache, and cleanup surface.

```ts
interface CapabilityToken<T> {
  readonly id: symbol
  readonly name: string
}

type CapabilityProvider<T> = (scope: BundleOperationScope) => T
type CapabilityProviderMap = ReadonlyMap<
  CapabilityToken<unknown>,
  CapabilityProvider<unknown>
>

function capability<T = unknown>(name: string): CapabilityToken<T>

interface BundleOperationOptions {
  readonly signal?: AbortSignal
  readonly capabilityProviders?: CapabilityProviderMap
}
```

The codec or context factory consumes a token through the operation scope.

```ts
const artifactStore = capability<ArtifactStore>('artifact-store')

const registry = new BundleRegistry({
  capabilityProviders: new Map([
    [artifactStore, scope => createArtifactStore(scope)]
  ])
})

await registry.compose(declaration, {
  capabilityProviders: new Map([
    [artifactStore, scope => createRequestArtifactStore(scope)]
  ])
})
```

The constructor map supplies defaults. An operation map replaces those
defaults for that operation. A missing binding fails with
`capability_unbound`. Acquiring the same token again in one operation returns
the cached value. A different operation gets a fresh provider value and a new
cleanup lifetime.

Provider binding belongs to the host that owns the service implementation.
Token declaration belongs to the codec or domain contract. The generic
registry does not know what a capability means and does not keep a global
provider registry.
