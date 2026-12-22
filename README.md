# bitagent-composition

`bitagent-composition` implements family-neutral composition validation and pure planning. The versioned contracts live in `bitagent-composition-interface`. It does not contain store, SQL, kernel, runner, station, or benchmark policy.

## Phase 1 forms

The versioned forms are owned by `@bitspark/bitagent-composition-interface`.
This package implements their validation and planning. The contract home
supplies the schemas and fixtures at one pinned commit.

- `bitagent.composition.lock/1`
- `bitagent.composition.bundle-request/1`
- `bitagent.composition.bundle/1`
- `bitagent.composition.bundle-result/1`
- `bitagent.composition.audit-report/1`

Locks select immutable Git commits or artifact digests. Picks declare roles,
kinds, interface claims, dependencies, build profiles, and outputs. The
canonical lock identity is a `sha256:` digest. Duplicate JSON object keys and
unknown contract fields are rejected.

The library validates every shared form, plans an acyclic dependency graph,
checks selected interface claims, and constructs validated records. Its
materializer accepts folders handed over by a runner. Source mode reads the
locked Git blobs. Runtime modes build in an isolated temporary workspace from
those blobs, run the declared repository targets, and seal the declared output
paths. The handed-over checkout stays unchanged.

## Library

```js
import {
  digestLock,
  parseJson,
  planComposition,
  validateBundleRequest,
  validateLock,
} from '@bitspark/bitagent-composition';

const lock = validateLock(parseJson(lockText, 'lock.json'));
const digest = digestLock(lock);
const plan = planComposition(lock);
const request = validateBundleRequest(requestObject);
```

`src/index.mjs` is the generic composition surface. The repository provider
adapter exported by this package defines only a capability boundary. Git,
workspace, command, archive, and artifact implementations remain supplied by
the caller. Provider runtime policy is intentionally not a dependency of this
package. The old permissive lock and per-case result forms are not accepted as
the new bundle forms.

The source tree follows the protocol boundaries used by the DataPack reference
implementation. `src/data` contains wire models and fact accessors. `src/spi`
contains the codec, registry, scope, capability, and error contracts.
`src/core` contains canonical traversal, hashing, and operation scopes.
`src/codecs` contains reusable kind codecs and `src/providers` contains the
filesystem registry adapter plus command, input, and repository providers. The
provider-neutral ZIP codec and generic declaration archive bridge live beside
the provider facades, while repository archive verification remains in
`src/providers/repository`.
`src/examples` contains registry wiring examples. `src/core.mjs` is the
data/SPI/core barrel, while `src/index.mjs` adds codecs, providers,
and examples for the package surface.

## Registered-kind bundles v2

The additive `@bitspark/bitagent-composition/v2` export provides the
`RegisteredDataPackRegistry`. A consumer registers a versioned implementation
identity, its codec, and its data contract through one boundary.

```ts
registry.register(
  {
    form: 'bitspark.bundle-kind-registration/2',
    name: 'consumer.file/2',
    version: '2.0.0',
    digest: 'sha256:<implementation-digest>',
    contract: { name: 'bitspark.bundle-kind-contract', version: '1.0.0' },
    capabilities: [],
  },
  codec,
  contract,
)
const materialized = await registry.compose(declaration)
const lock = registry.createLock(declaration)
```

The registration `digest` is an implementation identity claim. The generic
registry validates its `sha256:` shape and carries it into lock and manifest
identity, but it cannot inspect a JavaScript codec or the package that supplied
it. A package loader that has independently hashed the implementation artifact
can enforce the claim before registration by passing
`{ implementationDigest }` as the fourth argument to `register`, or by calling
`verifyBundleKindImplementationDigest` directly. Without that independent
comparison, the digest is recorded as a producer claim rather than proof that
the runtime implementation bytes are the claimed bytes.

`BundleDeclarationV2` and `BundleMaterializedV2` retain the recursive map of
named child arrays. The registry delegates recursion, cycle refusal,
operation cleanup, cancellation, and canonical hashing to the generic
`DataPackRegistry`. The v2 hash includes the registered kind identities, so a
changed implementation digest changes the lock root. `createManifest` emits
the same identities and accepts open string-valued file kinds, preserving
consumer extensions without a central file-kind catalogue.

The existing v1 `BundleRegistry`, repository composer, and v1 archive forms
remain callable. The v2 CLI is additive and loads a consumer module exporting
`dataPackExtension` with form `bitspark.composition.extension/2`.

The repository provider also has a v2 adapter at
`@bitspark/bitagent-composition/providers/repository`. Its
`createRepositoryRegistryV2` registers the repository bundle and its lock,
pick, artifact, manifest, and component child kinds through the same registry
boundary. The caller supplies the provider implementation and its digest, so
Git, workspace, command, archive, and artifact capabilities remain replaceable
and owned by the embedding environment.

The data layer is split by ownership. `src/data/pack` contains the agnostic
recursive pack model, slot normalization, and recipe hashing. `src/data/composition`
contains lock, request, manifest, result, audit, repository-target, and machine
fact contracts. `src/data/validation` contains only shared structural helpers.
The composition contracts depend on those helpers, while the pack model depends
on the helpers and canonical JSON. Provider and registry modules import the
specific pack or composition module they use instead of reaching through a
mixed implementation module. The `@bitspark/bitagent-composition/data/pack`
and `@bitspark/bitagent-composition/data/composition` subpaths expose those
boundaries directly.

## CLI

The pure Phase 1 CLI is `bitagent-bundle`.

```text
node bin/bitagent-bundle.mjs lock verify --file lock.json
node bin/bitagent-bundle.mjs plan --options request.json
node bin/bitagent-bundle.mjs compose --options request.json --sources sources.json --out out
node bin/bitagent-bundle.mjs verify --archive out/bundle.zip --into unpacked
node bin/bitagent-bundle.mjs verify --manifest manifest.json --result result.json --request request.json
node bin/bitagent-bundle.mjs inspect --manifest manifest.json
node bin/bitagent-bundle.mjs audit --config audit.json
node bin/bitagent-bundle.mjs v2 pack compose --declaration declaration.json --extension consumer-extension.mjs \
  --files files.json --lock out/lock.json --manifest out/manifest.json --archive out/bundle.zip
node bin/bitagent-bundle.mjs v2 pack decompose --declaration materialized.json --extension consumer-extension.mjs
```

Each successful command writes machine-readable JSON to stdout. Diagnostics go
to stderr. `compose` writes a deterministic stored ZIP and result, reopens the
temporary archive, and only then publishes the requested archive path.
`verify --archive` checks
the ZIP, lock, manifest, file hashes, and extraction paths before unpacking.
The verified-bundle proof deliberately contains identity digests only. Consumers
read component folder, repository, and commit identities from the extracted
root `manifest.json`, whose canonical digest is the proof's `manifestDigest`.
This binds component identity to the verified manifest without duplicating a
second component catalogue in the proof form.

`lock.inputs` declares external files by archive-relative `name`, SHA-256
`digest`, and `mediaType`. The matching `sources.inputs` handoff supplies each
file's local path. Compose verifies the bytes before placing them at the bundle
root, records them as `kind: "input"` manifest files without component commit
identity, and rejects missing, mismatched, overlapping, or colliding paths.

CLI refusal categories have stable process exits. Schema and identity errors use
2, graph errors 3, build errors 4, output errors 5, policy errors 6, archive
errors 7, unpacked-tree differences 8, and a requested feature that is not
available in this contract uses 9. The failed bundle result still carries the
versioned diagnostic code, such as `not-available-yet`.

The v2 command loads one or more consumer extensions and invokes only the
registered kinds in the declaration. Entries supplied with `--steps` are
executed in their declared order through the same registered-kind boundary
before the bundle is composed. A step codec may return normally or raise its
own refusal code, which the CLI preserves in its machine-readable failure.
Extensions may also provide operation-scoped `capabilityBindings`; this keeps
capability providers in the consumer module while the CLI supplies the
registry's generic traversal and cleanup. `--lock`, `--manifest`, and `--archive`
write the corresponding v2 outputs. `--files` is a JSON array (or an object
with a `files` array) supplied by the consumer. Each entry has an archive
relative `path` and one of `bytesBase64`, `bytes`, `content`, or `source`, plus
an optional producer `kind`, type, executable mark, and symlink target. The
extension remains the owner of the step implementation. The CLI only loads
the extension, runs the registry, and publishes these requested artifacts.

The extension boundary for capability-backed steps is:

```ts
type DataPackExtension = {
  form: 'bitspark.composition.extension/2';
  name: string;
  version: string;
  kinds?: readonly { kind: string; version: string; digest?: string }[];
  capabilityBindings?: Iterable<{
    capability: Capability<unknown>;
    acquire: (scope: ManagedScope) => unknown;
  }>;
  register: (registry: RegisteredDataPackRegistry) => void | Promise<void>;
};
```

The CLI gathers bindings from all loaded extensions before opening registry
operations. It does not interpret capability names or provide domain services.

The manifest `tool.version` is read from the installed package metadata. Release
automation can provide `BITAGENT_TOOL_VERSION` when packaging from a source tree,
so a release does not inherit a stale source fallback.

## Ownership

- Interfaces own domain types, registries, profiles, and schemas.
- Implementations own domain behavior and their own build declarations.
- Harnesses own executable cases and correctness interpretation.
- Provider runtime owns opening, holding, restoring, observing, and closing.
- Runs repositories own concrete locks, results, reports, pages, and policy.
- This repository owns generic composition validation, dependency planning, and
  bundle materialization from the selected repository declarations. The
  contract home owns the generic forms.

## Runtime bundle contract

The materializer consumes the repository target declaration supplied by each
Git pick.

```json
{
  "form": "bitspark.repository-targets/v1",
  "targets": {
    "install": { "purpose": "build", "commands": { "any": ["npm", "ci"] } },
    "build": { "purpose": "build", "commands": { "any": ["npm", "run", "build"] } },
    "test": { "purpose": "test", "commands": { "any": ["npm", "test"] } },
    "run": { "purpose": "run", "commands": { "any": ["node", "launch.mjs"] }, "requires": { "facts": [{ "name": "node", "atLeast": "20.0.0", "optional": true }], "needs": [{ "program": "node", "version": "20.0.0" }] } }
  },
  "sources": []
}
```

`buildProfile` selects the build or test target for a pick. The request's
`installDependencies` flag runs the `install` target. `runTests` runs the
selected test target. A target's `children` are expanded in declaration order,
and target machine-fact requirements are checked before a command runs. A fact
requirement may set `optional` to `true` when the command can run without that
fact. Program needs may carry a non-empty consumer-defined `version` string
alongside the program name. These declarations are retained in the manifest so
a reader can distinguish an optional machine fact from a versioned program
need.

Runtime output selections use paths relative to the isolated workspace. A
selection with path `.` carries the complete workspace, including installed
packages. Runtime-and-source mode stores runtime files below a `runtime` folder
beside the selected source files. ZIP external attributes preserve executable
bits, and safe symbolic links whose targets stay inside the selected output are
preserved as symbolic links. Links with unresolved or outside targets are
refused. The archive contains `runtime-platform.json` with the build machine
facts. `verify --archive` compares its operating-system and CPU-architecture
facts with the machine running verification before extraction, naming any
mismatch and refusing to unpack. The lock and request network policies apply only to composition and build
commands. Offline settings such as npm's offline mode are advisory. The archive
does not provide an operating-system network sandbox and cannot enforce network
policy for a later consumer process. Consumers that require network isolation
must enforce it at their execution boundary. The result records the effective
network policy for every build and test step, the target commands covered by the
step, and `enforced: false` to make clear that the current provider did not
install an operating-system network boundary.

Every entry in `manifest.files` carries a required boolean `executable` field.
Archive verification compares that declaration with the ZIP entry mode, so a
consumer can diagnose mode loss after extraction from the manifest itself.

### Runtime platform scope

`source` bundles contain committed blobs and are suitable for reading on any
platform with a contract reader. `runtime` and `runtime-and-source` bundles are
`host-runtime` artifacts. Their `runtime-platform.json` records the composing
host's operating system, CPU architecture, Node version, Git version, and npm
version when available.

| Platform | Composition and consumer conditions |
| --- | --- |
| Linux x64 | The exercised runtime path. A consumer needs the declared Node, external programs, and any native dependencies for Linux x64. |
| Windows x64 | The Node and Git composition path is designed to run on Windows. A consumer needs Windows-built dependencies. POSIX executable bits do not make a Windows file runnable. |
| macOS x64 or arm64 | Source reading is portable. Runtime composition and consumption require a matching macOS toolchain and native dependencies. These targets are not exercised by this repository's runtime fixture. |
| Linux arm64 | Source reading is portable. Runtime composition and consumption require a matching arm64 toolchain and native dependencies. This target is not exercised by this repository's runtime fixture. |

Runtime bundles are single-platform artifacts. The manifest has no selection
contract for several platform variants in one archive, so a multi-platform
archive would leave the consumer without a defined choice of files and command.
Publish one runtime archive per operating-system and architecture pair. A
source bundle can accompany each archive when a consumer also needs the source.

`includeEvidence` remains refused because the bundle manifest has no defined
archive placement for evidence. When `includeTestReports` is enabled, each
selected component gets a deterministic `reports/<pick-id>.json` archive entry
with manifest kind `test-report`. It records the test status, counts, command
steps, and base64-encoded stdout and stderr, so a consumer can inspect exactly
what ran without rerunning the test suite. Directory outputs do not by themselves define a consumer command, so
`manifest.entrypoints` remains the file and output-location index. A lock selects
a consumer command explicitly with `runProfile`.
`runOutput` may name the runtime output whose directory is the command's working
directory. When it is omitted, a single runtime output is selected implicitly.
When a pick declares several runtime outputs, the command runs at the pick's
runtime root, so one command can coordinate those outputs. A pick with no
materialized runtime root is refused.

```json
{
  "runProfile": "run",
  "runOutput": "package",
  "outputs": [{ "name": "package", "path": ".", "kind": "runtime" }]
}
```

The manifest's `commands` array contains the platform-resolved argv and
archive-relative working directory for each selected run target.
`manifest.requirements` carries its declared machine and external needs.
Lifecycle targets such as install, build, and test are not inferred as consumer
commands. A runtime with no selected `runProfile` records that limitation
explicitly.

Source-mode picks may set `source.subdirectory` to a repository-relative folder.
Only tracked committed files below that folder are included, with their
repository paths preserved under the component. The manifest records the folder
and the source digest covers that selected set. These source-only picks require
the repository role declaration but do not require `.bitagent/targets.json`.

## Recursive bundle declarations

The generic bundle registry is the recursion boundary. A declaration has a
kind, tuple facts, and named ports whose values are ordered child arrays.

```json
{
  "kind": "bitspark.application/1",
  "facts": [["repository", "Bitspark/example"]],
  "slots": {
    "runtime": [{
      "kind": "bitspark.node-package/1",
      "facts": [["profile", "production"]],
      "slots": {}
    }]
  }
}
```

Each registered kind supplies the domain implementation. The agnostic
`DataPackRegistry` validates and hashes the declaration after canonical
normalization, materializes child slots first, and then invokes the codec with
the recursively materialized node and that kind's context value. The context is
the only side-effect surface. The registry owns traversal, cycle checks,
canonical hashes, operation lifetime, and inverse traversal.

```ts
interface ContextScope {
  readonly signal: AbortSignal;
  readonly path: readonly (string | number)[];
  acquire<T>(capability: Capability<T>): T;
}

interface ManagedScope extends ContextScope {
  fork(path: readonly (string | number)[]): ManagedScope;
  defer(cleanup: () => void | Promise<void>): void;
  close(): Promise<void>;
}

interface DataPackCodec<C, D> {
  createComposeContext(scope: ContextScope, meta: NodeMetadata): C;
  compose(node: ComposeNode, context: C, meta: NodeMetadata): DataPackMaterialization | PromiseLike<DataPackMaterialization>;
  createDecomposeContext(scope: ContextScope, meta: NodeMetadata): D;
  decompose(node: DecomposeNode, context: D, meta: NodeMetadata): DataPackDeclaration | PromiseLike<DataPackDeclaration>;
}

interface CapabilityBinding<T> {
  readonly capability: Capability<T>;
  readonly acquire: (scope: ManagedScope) => T;
}

interface RegistryOptions {
  readonly signal?: AbortSignal;
  readonly capabilityBindings?: Iterable<CapabilityBinding<unknown>>;
  readonly capabilityFingerprint?: string;
  readonly environmentFingerprint?: string;
}
interface DataPackRegistryOptions extends RegistryOptions {
  readonly scopeFactory?: OperationScopeFactory;
  readonly operationScopeFactory?: OperationScopeFactory;
  readonly cachePolicy?: 'none' | 'operation' | 'session' | 'persistent';
  readonly codecVersion?: string;
  readonly cacheStore?: { get(key: string): unknown; set(key: string, value: DataPackCacheRecord): unknown };
}

interface DataPackCacheRecord {
  readonly form: 'bitspark.bundle-cache-record/1';
  readonly phase: 'compose' | 'decompose';
  readonly inputHash: Sha256;
  readonly outputHash: Sha256;
  readonly value: DataPackDeclaration | DataPackMaterialization;
}

interface DataPackRegistrySurface {
  register<C, D>(kind: string, codec: DataPackCodec<C, D>, contract: DataPackContract): this;
  canonicalize(pack: DataPackDeclaration | DataPackMaterialization, phase: 'logical' | 'materialized'): DataPackDeclaration | DataPackMaterialization;
  hash(pack: DataPackDeclaration | DataPackMaterialization, phase: 'logical' | 'materialized'): Sha256;
  compose(pack: DataPackDeclaration, options?: RegistryOptions): Promise<DataPackMaterialization>;
  decompose(pack: DataPackMaterialization, options?: RegistryOptions): Promise<DataPackDeclaration>;
  withOperation<T>(work: (scope: OperationScope) => T | PromiseLike<T>, options?: RegistryOptions): Promise<T>;
  composeInScope(pack: DataPackDeclaration, scope: ManagedScope): Promise<DataPackMaterialization>;
  decomposeInScope(pack: DataPackMaterialization, scope: ManagedScope): Promise<DataPackDeclaration>;
}

declare const DataPackRegistry: {
  new(options?: DataPackRegistryOptions): DataPackRegistrySurface;
};
```

`DataPackRegistry` invokes `createComposeContext` and `compose` on the way down,
then `createDecomposeContext` and `decompose` on the way back up. Providers bind
capabilities through `CapabilityBinding` values. A binding is selected by token
identity, acquired lazily, cached for the operation, and owned by the operation
scope. The token factory form remains available for small in-memory codecs.

The registry cache defaults to `operation` scope. `session` and `persistent`
reuse are opt-in. Reuse keys include the phase, input recipe or materialization
hash, codec version, provider identity, execution policy, environment
fingerprint, and optional capability fingerprint. Persistent records carry both
input and output hashes and are ignored when their content does not match.
Operations with bound capabilities do not share session or persistent entries
unless the caller supplies a stable `capabilityFingerprint` for those bindings.
The generic registry accepts a persistent `cacheStore`. `BundleRegistry`
supports operation and session caching because a generic data cache cannot
recreate its filesystem handles across sessions.

The package's `BundleRegistry` is a filesystem adapter layered beside this
agnostic registry. It adds session-local directories, `BundleOutput` and
`BundleInput` capabilities, archive publication, and symlink-safe adoption.
Those operational paths are returned only by `BundleRegistry` handles and are
never part of a logical `DataPack`.

```ts
export type SlotMap<P> = Readonly<Record<string, readonly P[]>>;

export type DataPackMaterialization = {
  readonly kind: string;
  readonly facts: readonly BundleFact[];
  readonly slots: SlotMap<DataPackMaterialization>;
};

export type DataPackDeclaration = {
  readonly kind: string;
  readonly facts: readonly BundleFact[];
  readonly slots: SlotMap<DataPackDeclaration>;
};

### Filesystem adapter types

export type BundleHandle = {
  readonly kind: string;
  readonly path: string;
  readonly facts: readonly BundleFact[];
  readonly slots: SlotMap<BundleHandle>;
  /** Registry-owned materialized pack, including transformed child slots. */
  readonly materialized?: DataPackMaterialization;
};

export type BundleOutput = {
  mkdir(relativePath?: string): Promise<void>;
  writeFile(relativePath: string, bytes: Uint8Array): Promise<void>;
  readFile(relativePath: string): Promise<Uint8Array>;
  setExecutable(relativePath: string, executable: boolean): Promise<void>;
  copy(bundle: DataPackMaterialization, relativePath?: string): Promise<void>;
  newContext(relativePath?: string): BundleOutput;
};

export type BundleInput = {
  readonly bundle: Pick<BundleHandle, 'path' | 'facts'>;
  readFile(relativePath: string): Promise<Uint8Array>;
  list(relativePath?: string): Promise<readonly { path: string; type: 'file' | 'directory'; executable: boolean }[]>;
  child(relativePath: string, facts?: readonly BundleFact[]): BundleInput;
};

export type BundleScope = {
  output?: BundleOutput;
  input?: BundleInput;
  newContext(segment?: string): BundleScope;
};

const registry = new BundleRegistry();
registerBasicComposers(registry);
registerBundleAssembly(registry);
registerRepositoryComposer(registry);
const result = await registry.compose(declaration);
```

The declaration passed to `compose` remains the path-free `{ kind, facts,
slots }` contract. `DataPackMaterialization` is the recursive serializable result.
`BundleHandle` is the registry-owned runtime result with a session-local root
path. That path is excluded from recipe hashes. Filesystem providers receive
materialized child packs and use the scoped `BundleScope` for child operations.

The shipped context-only kinds are `bitspark.bundle.file/1` for declarative
text or base64 files, `bitspark.bundle.directory/1` for composing child slots,
`bitspark.bundle-assembly/1` for a deterministic child manifest, and
`bitspark.repository/1` for an offline repository identity around a prebuilt
`tree` slot. The repository kind does not clone, fetch, install packages, or
verify a Git commit. The caller that supplies the tree owns that authority.
Package-manager kinds remain independently registered implementations because
they need explicit input and process capabilities.

Callers that need a generic deterministic archive can use the declaration bridge
with their caller-owned registry.

```ts
const archive = await composeBundleDeclaration({
  declaration,
  registry,
  outDirectory: './out',
});
```

The archive contains a versioned `bundle-archive.json` manifest, the canonical
`bundle-declaration.json`, and materialized files below `bundle/`. The manifest
uses the `zip` format with stored entries and a deterministic source-date policy.
It records a size and SHA-256 digest for the declaration and every payload file,
including file type and executable mode, then requires the reader to verify the
listed set exactly. The recipe hash binds the declaration to the materialized
tree. The bridge does not add kinds or package-manager behavior. Those remain
independently registered composers.

Inverse operations use the read-only `BundleInput` capability. `createBundleInput`
validates paths and rejects symbolic links. `decomposeBundleAssembly` reads the
assembly manifest and returns its materialized child inputs. It does not infer
child declaration kinds because the assembly manifest does not record them.

The filesystem adapter is the operational entry point. `BundleRegistry.compose(declaration)`
materializes a declaration and returns a `BundleHandle`. `BundleRegistry.decompose(handle)`
recursively reads that handle, invokes each registered kind's `decompose` method,
and returns a path-free logical pack. A kind that supports the inverse operation
must register a `decompose(pack, context, metadata)` implementation. One-way
kinds may omit it and the registry reports `implementation_invalid` if callers
try to decompose one.
`BundleRegistry.decomposePack(pack)` performs the same inverse traversal when the
caller has a path-free materialized pack. `BundleHandle.materialized` preserves
the complete returned materialized pack when a kind intentionally transforms its
child slots.

Generic declaration archives have separate extraction and verification semantics.
`extractBundleArchive` validates the canonical declaration and writes entries
below the `bundle/` root. `decomposeBundleArchive` is a compatibility bridge for
archive workflows. It extracts the archive and, only when `verifyAgainstRegistry: true` and a registry surface are supplied,
recomposes the declaration and compares file bytes and executable bits. It does
not invoke a kind's `decompose` method. Use `registry.decompose` for the true
recursive inverse, and treat archive extraction as an I/O operation rather than
logical decomposition.

Generic failures are `DataPackError` values. Filesystem failures are
`BundleOperationError` or `BundleRegistryError` values with a stable
`code` and structured `details`. Recursive registry failures include an
`operation` (`compose` or `decompose`), a node `path` made from slot names and
indexes, and the original `cause` when one exists. Archive failures use the same
shape with archive entry paths where applicable.

`DataPackRegistry` owns recipe addresses, generic in-flight reuse, cycle
rejection, recursive traversal, and canonical pack realization. `BundleRegistry`
is the filesystem facade. It owns session directories, safe filesystem
publication, and physical handle reuse while delegating the recursive traversal
guarantees to `DataPackRegistry`. Decomposition recursively transforms
materialized child packs into logical child packs before invoking the parent
decomposer. A recipe address is derived from the kind, canonical facts, and
normalized slot lists with their child recipe addresses.
New bundle meanings such as repositories, single files, directories, npm
packages, or pip packages are independent registered kinds. Their facts and
composers own the corresponding domain rules. The adapter fills `result.path`
with the session-local directory, while `result.materialized` and `result.facts`
describe the materialized output. Neither the path nor the returned facts
participate in the recipe address. Call `BundleRegistry.close()` after
consumers finish with returned handles.

For asynchronous external commands, the package exports `runCommand`. It is a
capability implementation that accepts an `AbortSignal`, timeout, bounded output
limits, and process-group cleanup. Target execution is asynchronous and
cancellable through `runCommand`. Git and archive file operations remain
synchronous within their provider implementation. A provider that needs
cancellable build execution should acquire `runCommand` through its
operation-scoped command capability.

## Validation

```text
npm test
npm run typecheck
```

Tests cover duplicate-key rejection, canonical digesting, recursive bundle
materialization and reuse, dependency order and cycles, interface claims,
repository-target validation, runtime installation and test execution,
executable ZIP entries, deterministic ZIP creation, archive reopening, and
strict shared schemas. A runner remains responsible for handing compose the
declared source folders and machine facts.
