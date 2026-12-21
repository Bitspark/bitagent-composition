# Repository bundle provider

`src/codecs/repository-bundle-provider.mjs` defines a capability boundary for repository
bundles. The generic registry still owns recursive traversal, recipe identity,
operation lifetime, and the session directory. A repository implementation owns
the meaning of its facts and the policy for obtaining source files, producing an
archive, and resolving that archive later.

## Provider contract

The provider receives the current node and the operation context. It may use the
capabilities supplied by the caller through `services`.

```ts
interface RepositoryBundleImplementation {
  compose(input: {
    node: DataPackDeclaration
    output?: unknown
    context: DataPackContext<unknown>
    meta?: unknown
    services: RepositoryBundleServices
  }): RepositoryBundleComposeResult | Promise<RepositoryBundleComposeResult>

  decompose(input: {
    node: DataPackMaterialization
    archive?: RepositoryArtifactReference
    input?: unknown
    context: DataPackContext<unknown>
    meta?: unknown
    services: RepositoryBundleServices
  }): RepositoryBundleDecomposeResult | Promise<RepositoryBundleDecomposeResult>
}
```

`compose` returns facts plus a manifest pack and an archive artifact reference.
Optional component packs are placed in the `components` slot. The adapter turns
this result into one recursive materialized pack with `manifest`, `archive`,
and `components` slots. `decompose` receives the archive reference from that
slot and returns the logical facts and child slots for the registry to continue
traversing. The registry retains the complete transformed pack on
`BundleHandle.materialized` and uses it when `registry.decompose(handle)` runs.
Callers that already have a pathless materialized pack can use
`registry.decomposePack(pack)`.

## Capability services

The provider is constructed with an explicit service set. Each service is
replaceable and can be implemented by the host application.

```ts
interface RepositoryBundleServices {
  git: RepositoryGitCapability
  workspaces: RepositoryWorkspaceCapability
  commands: RepositoryCommandCapability
  archives: RepositoryArchiveCapability
  artifacts: RepositoryArtifactCapability
}
```

The interfaces cover Git inspection, isolated workspace allocation, command
execution, archive read/write/verification, and artifact storage or resolution.
The module does not choose a Git client, process runner, archive format, or
artifact store. Those choices remain with the provider host.

Declare capability tokens separately from their host-owned providers.

```ts
import { BundleRegistry, capability } from '@bitspark/bitagent-composition'

const gitCapability = capability<RepositoryGitCapability>('repository.git')
const workspaceCapability = capability<RepositoryWorkspaceCapability>('repository.workspaces')
const commandCapability = capability<RepositoryCommandCapability>('repository.commands')
const archiveCapability = capability<RepositoryArchiveCapability>('repository.archives')
const artifactCapability = capability<RepositoryArtifactCapability>('repository.artifacts')

const registry = new BundleRegistry({
  capabilityProviders: new Map([
    [gitCapability, scope => createGitService(scope)],
    [workspaceCapability, scope => createWorkspaceService(scope)],
    [commandCapability, scope => createCommandService(scope)],
    [archiveCapability, scope => createArchiveService(scope)],
    [artifactCapability, scope => createArtifactService(scope)]
  ])
})
```

For registry-backed composition, resolve those services from the operation
context so each nested operation gets the host's scoped capabilities and
cleanup. The context supplied by `BundleRegistry` exposes `signal`, `acquire`,
and `defer` alongside `context()` and `newContext()`.

```ts
const provider = createRepositoryBundleProvider(
  (context, meta) => ({
    git: context.acquire(gitCapability),
    workspaces: context.acquire(workspaceCapability),
    commands: context.acquire(commandCapability),
    archives: context.acquire(archiveCapability),
    artifacts: context.acquire(artifactCapability),
  }),
  implementation,
)
```

Register temporary workspaces, child processes, and open artifact handles with
`context.defer(...)`. Cleanup runs in reverse order after all sibling codecs
have settled, including a failed or cancelled composition. A fixed service
object remains useful for hosts that already own the complete operation scope.

## Registration

The adapter can be registered as an ordinary registry kind. The repository
provider contract has transformed materialized slots because its logical slots
(`lock` and `picks`) are represented by a manifest, archive, and optional
components after composition.

```ts
const provider = createRepositoryBundleProvider(services, implementation)
const codec = createRepositoryBundleCodec(provider)

registry.register(repositoryProviderBundleKind, codec, repositoryBundleContract)
```

The exact registration call depends on the registry version in use. The
important boundary is that the registry invokes the codec and supplies the
operation context. The codec does not access a global filesystem or process
environment.

When importing from the package root, the provider kind is named
`repositoryProviderBundleKind`. The existing `repositoryBundleKind` export is
reserved for the offline repository tree materializer.

## Artifact identity

An archive is represented as a recursive artifact pack. Its URI, digest, byte
size, media type, and optional manifest digest are facts.

```ts
const archive = artifactReference({
  uri: 'artifact://repository/abc.zip',
  digest: 'sha256:…',
  size: 1234,
  mediaType: 'application/zip'
})
```

The registry can therefore address and compose the artifact as data while the
artifact service retains authority over transport and storage.

