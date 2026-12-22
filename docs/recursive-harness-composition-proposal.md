# Proposal for one recursive harness composition path

Status: proposed design. No implementation is included in this document.

## Decision sought

Make one versioned recursive bundle declaration the canonical input to the
composition harness. Put repository and artifact pins in typed child
declarations, derive the bundle lock from that declaration and the registered
kind identities, and keep physical source handoffs as operation-scoped inputs.

The v2 registered-kind boundary is the intended integration point. The v1
repository lock and archive forms remain a compatibility projection during the
migration.

## Current state

The package has three identity paths.

The v1 repository path is implemented by
`src/providers/repository-composition.mjs` and exposes the following contract.

```ts
export function composeBundle(input: {
  request: BundleRequest;
  sources: CompositionSources;
  outDirectory: string;
  signal?: AbortSignal;
}): Promise<{
  archivePath: string;
  resultPath: string;
  result: BundleResult;
  manifest: BundleManifest;
  lockDigest: Sha256;
  requestDigest: Sha256;
}>;
```

It owns lock validation, dependency planning, Git source validation, build and
test execution, runtime output selection, report creation, command metadata,
platform evidence, and archive assembly.

The generic path is implemented by `BundleRegistry` and
`composeBundleDeclaration`.

```ts
interface BundleRegistrySurface {
  compose(
    declaration: BundleDeclaration,
    options?: BundleOperationOptions
  ): Promise<BundleHandle>;

  decompose(
    bundle: BundleHandle,
    options?: BundleOperationOptions
  ): Promise<DataPackDeclaration>;
}
```

It owns canonical recursive traversal, recipe hashing, cycle refusal,
operation cleanup, materialization, and generic archive handling. It has no
meaning for repository roles, Git commits, build profiles, or lock picks.

The v2 path is implemented by `RegisteredDataPackRegistry` and already combines
recursive declarations with registered implementation identities.

```ts
interface RegisteredDataPackRegistry {
  register(
    registration: BundleKindRegistrationV2,
    codec: DataPackCodec,
    contract: DataPackContract
  ): this;

  compose(
    pack: BundleDeclarationV2,
    options?: RegistryOptions
  ): Promise<BundleMaterializedV2>;

  createLock(root: BundleDeclarationV2): BundleLockV2;
}
```

`createRepositoryRegistryV2` registers the repository bundle and its child
kinds through this boundary. The v1 repository composer still bypasses that
registry, so the harness has no single source of declaration identity.

## Target architecture

The harness consumes one `BundleDeclarationV2`. The root kind represents the
composition being requested. Repository picks, external inputs, runtime
selections, and reports are represented by registered child kinds and named
slots. Source checkouts and artifact authorities remain operation-scoped
handoffs.

The following is a schematic proposal. It is not a shipped form or final field
catalogue.

```json
{
  "form": "bitspark.bundle-declaration/2",
  "kind": "bitspark.composition/2",
  "facts": [
    ["compositionId", "example"],
    ["family", "example"],
    ["product", "runtime"],
    ["policy", { "network": "off" }]
  ],
  "slots": {
    "picks": [
      {
        "form": "bitspark.bundle-declaration/2",
        "kind": "bitspark.composition.pick/2",
        "facts": [
          ["id", "runtime"],
          ["role", "implementation"],
          ["version", "1.0.0"],
          ["source", {
            "type": "git",
            "repository": "Bitspark/example",
            "commit": "0123456789abcdef0123456789abcdef01234567"
          }],
          ["buildProfile", "build"],
          ["runProfile", "run"],
          ["runOutput", "package"]
        ],
        "slots": {}
      }
    ],
    "inputs": []
  }
}
```

Pin facts and relationships must be typed by the owning composition kinds.
Dependencies, interface claims, outputs, and target-source relations should use
named child slots where they have independent identity or cardinality rules.
The generic registry must not learn what `buildProfile`, Git, or a repository
role means.

The generic flow becomes:

1. Validate and canonicalize the recursive declaration.
2. Resolve and materialize child slots through `RegisteredDataPackRegistry`.
3. Invoke the registered composition root with materialized child packs,
   declared facts, and operation-scoped capabilities.
4. Let the root and child implementations use Git, workspace, command,
   archive, and artifact capabilities supplied by the embedding harness.
5. Generate a `BundleLockV2` from the declaration root and registered kind
   identities.
6. Pass the materialized root to the archive provider.
7. Verify the archive without loading producer codecs.

The proposed provider entry point is schematic.

```ts
interface PinnedBundleCompositionRequest {
  declaration: BundleDeclarationV2;
  sourceHandoff: CompositionSourceHandoff;
  outDirectory?: string;
  archiveName?: string;
  signal?: AbortSignal;
}

function composePinnedBundle(
  request: PinnedBundleCompositionRequest
): Promise<BundleV2ArchiveResult>;
```

`sourceHandoff` contains operation-local checkout and artifact authorities. Its
paths never enter declaration hashes. A handoff is valid only when its identity
matches a declared pin.

## Identity and pinning rules

The recursive declaration is the source of truth for output-affecting pins.
Git commits, artifact digests, contract versions, dependency relations,
profiles, output selections, toolchain facts, and execution policy must either
be represented in declaration facts or in typed child declarations.

The v2 lock envelope records the declaration root and the registered
implementation identities. The root hash already covers the recursive pin
facts. A second opaque copy of the v1 lock must not be embedded as one fact.

The v1 `CompositionLock` remains useful as a compatibility projection. An
adapter may convert a v1 lock into the recursive v2 declaration and derive v1
manifest and result forms from the v2 materialization. The adapter must not
become a second independently maintained composition implementation.

## What `bitagent-composition` is missing

The following pieces are required before the concept is complete.

### A single harness entry point

There is no public operation that accepts a recursive declaration, receives the
source handoff capabilities, runs repository composition through the registered
registry, and produces a verified archive. `composeBundle` and
`composeBundleV2Archive` currently serve separate paths.

### Typed composition and pick kinds

The v2 repository adapter registers repository child kinds, but those child
kinds are still mostly opaque. The package needs versioned contracts for the
composition root, pick pins, external inputs, dependency claims, target source
relations, output selections, lifecycle results, and report files.

### A source-handoff contract

`CompositionSources` is keyed by v1 pick IDs and absolute roots. The unified
path needs an operation-scoped handoff contract keyed by declared pin identity.
It must validate that the handed checkout is at the declared commit and keep
the physical path out of canonical identity.

### A physical materialization and archive bridge

The v2 registry returns serializable `BundleMaterializedV2` packs. The v1
filesystem registry returns `BundleHandle` values with session-local paths.
Those are different operational contracts. A v2 root implementation cannot
assume that a child pack has a filesystem root.

The v2 archive helper currently accepts caller-owned file entries through
`composeBundleV2Archive`. It does not publish a materialized root directory or
derive archive files from a registered kind. The unified path needs an explicit
provider-owned output contract. It must either let a registered root emit
archive-relative files through an archive capability, or add a scoped
materialized-output handle whose path remains outside declaration identity.
The choice belongs to the archive and repository providers, not the generic
declaration model.

### Registered ownership for repository policy

The v1 composer still owns Git policy, lifecycle execution, runtime output
selection, platform evidence, test reports, and archive assembly in one closed
module. Those meanings need to move into registered provider implementations
and capabilities while the generic registry remains agnostic.

### Registration-aware cache identity

`RegisteredDataPackRegistry.hash()` includes kind registration identities, while
the underlying generic cache identity does not. The cache key must include the
registered kind name, version, implementation digest, contract identity, and
capability identity before v2 becomes the sole composition path.

### Lock and manifest projection rules

The package needs an explicit rule for deriving v1 lock, manifest, and result
forms from the v2 declaration and materialization. It also needs a codec-free
verification rule that checks declaration root, lock digest, kind identities,
pin facts, file descriptors, and extraction safety.

### Command and report ownership

Build and test commands run during composition. Consumer `runProfile` commands
are recorded for downstream use. The unified contract must distinguish those
two behaviors and assign command metadata, requirements, test reports, and
runtime entrypoints to registered meanings instead of leaving them in the v1
composer.

### Harness fixture migration and parity coverage

The existing harness needs recursive declaration fixtures, v2 lock fixtures,
source handoff fixtures, missing-handoff refusals, commit mismatch refusals,
dependency planning checks, deterministic archive checks, and v1 projection
parity tests. The current v1 fixture suite does not establish those properties.

## Migration plan

1. Define the v2 composition and pick contracts and their canonical pin facts.
2. Add the v1 `CompositionLock` to v2 declaration adapter.
3. Add the source-handoff capability and root composition entry point.
4. Migrate harness fixtures to recursive declarations and v2 locks.
5. Move repository lifecycle, output, report, command, and platform policies
   behind registered provider implementations.
6. Make the v1 CLI and archive forms compatibility projections through the v2
   path.
7. Remove the direct v1 orchestration path after parity and independent
   extension tests pass.

## Acceptance criteria

- The harness accepts one recursive declaration and one operation-scoped source
  handoff contract.
- Every output-affecting pin changes the declaration root or a registered kind
  identity.
- The generic registry remains free of repository and harness policy.
- An independently supplied kind participates through the same registration
  boundary as built-in kinds.
- The same declaration produces the same lock root and deterministic archive
  when its declared pins and capabilities are equivalent.
- A changed implementation digest, contract, toolchain fact, source commit, or
  dependency relation changes the composition identity.
- Physical checkout paths and temporary output paths never enter identity.
- Archive verification succeeds without loading producer implementations.
- v1 locks, manifests, results, and CLI behavior remain available through an
  explicit compatibility adapter during migration.

## Architectural qualification

This proposal addresses the remaining qualification in
`docs/architecture-cases/0001-v2-closed-repository-road.md`. It applies
[AC-02](https://github.com/Bitspark/platform/blob/main/docs/concepts/architectural-correctness.md#ac-02),
[AC-03](https://github.com/Bitspark/platform/blob/main/docs/concepts/architectural-correctness.md#ac-03),
[AC-04](https://github.com/Bitspark/platform/blob/main/docs/concepts/architectural-correctness.md#ac-04),
[AC-05](https://github.com/Bitspark/platform/blob/main/docs/concepts/architectural-correctness.md#ac-05),
[AC-09](https://github.com/Bitspark/platform/blob/main/docs/concepts/architectural-correctness.md#ac-09),
[AC-11](https://github.com/Bitspark/platform/blob/main/docs/concepts/architectural-correctness.md#ac-11),
and [AC-12](https://github.com/Bitspark/platform/blob/main/docs/concepts/architectural-correctness.md#ac-12).

The proposal is not evidence that the correction is complete. The case remains
partially corrected until the v1 repository policies have moved through the
registered provider boundary and the harness has demonstrated an independent
consumer contribution through that same path.
