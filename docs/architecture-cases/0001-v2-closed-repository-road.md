# AC-BITAGENT-001: Repository composition closes the kind boundary

**Status:** Partially corrected under issue 9. The v2 contract and registered-kind
registry are landed. The v1 repository composer remains a legacy closed path
until it is migrated to the v2 provider composition.
**Scope:** `bitagent-composition` at `d066b5402d842be387570a54842b079aed8bf3ee`, including `src/providers/bundle-registry.mjs` and `src/providers/repository-composition.mjs`.

## Rules involved

This case involves [AC-09](https://github.com/Bitspark/platform/blob/main/docs/concepts/architectural-correctness.md#ac-09) and [AC-11](https://github.com/Bitspark/platform/blob/main/docs/concepts/architectural-correctness.md#ac-11).

AC-09 is violated because the public composition surface does not derive one interface for all bundle kinds. The generic declaration registry and the repository lock-and-picks composer are separate contracts, so a consumer cannot supply a new kind through the same entry point.

AC-11 is violated because recursive traversal, recipe identity, cycle checks, operation cleanup, Git policy, command execution, and archive assembly are split across a generic registry and a repository-specific registry. The same invariant traversal mechanism is therefore owned in more than one layer.

## Intended boundary

The agnostic registry owns declaration identity, canonical ordering, recursive traversal, cycle rejection, operation lifetime, cancellation, deterministic materialization, and core archive verification. A registered kind owns the meaning of its facts and the codec that transforms its children. Capabilities supply Git, workspace, command, archive, and artifact authority through explicit interfaces.

A consumer package must be able to register a kind and a contract without changing this repository's orchestration code. The built-in kinds use the same registration boundary as consumer kinds.

## Actual implementation and consequence

`DataPackRegistry` now owns the generic recursive path and `BundleRegistry` delegates its traversal to it. The legacy `repository-composition.mjs` still directly owns the lock, pick, Git, lifecycle, runtime-output, test-report, platform, and archive policies.

This means a consumer cannot add a repository-adjacent step, a custom file kind, or a post-archive check through the public composition entry point. Adding one requires changing the closed repository composer or creating a second orchestration path. Core verification also receives a closed file-kind catalogue instead of preserving namespaced extension kinds as opaque manifest entries.

## What worked and what it did not establish

The v1 registry passes recursive, cycle, cancellation, cache, archive, and provider tests. The repository composer passes source, runtime, input, report, and platform tests. Those results establish the existing v1 guarantees. They do not establish that an independent consumer can register a kind, replace a capability, or compose a new step without changing the repository implementation.

## Required correction

Version 2 must introduce a separate versioned declaration, kind contract, registry registration, lock identity, and manifest form. The registry must be the single traversal engine. It must include each registered kind's name, version, and digest in bundle identity and manifest metadata. Kind codecs must receive only their declared scoped capabilities. Core verification must operate without loading the kinds that produced an archive and must preserve extension file kinds under their own names.

The repository lock-and-picks behavior then becomes a provider composed from registered kinds and capability implementations. Version 1 remains callable and continues to verify version-1 archives without migration.

Kind digest qualification

The v2 registration digest is an implementation identity claim. The generic
registry validates its syntax and includes it in lock and manifest identity,
but it cannot derive bytes from an arbitrary runtime codec. A package loader
that has independently hashed the implementation artifact must compare that
trusted digest with `verifyBundleKindImplementationDigest` or the fourth
`register` argument before treating the registration as verified. A digest
without that comparison remains producer-supplied metadata.

## Correction and qualification status

The v2 contract, external consumer fixture, extension loader, registered-kind
registry, registry-free archive verifier, and repository provider adapter are
landed. They establish independent registration, recursive identity, cycle
refusal, consumer cleanup, and explicit repository child-kind registration
through the single generic registry. The v1 repository composer still owns its
lock, Git, lifecycle, runtime-output, test-report, platform, and archive policy.
Moving those policies into independently registered v2 kinds remains pending.

## Assessment lesson

A public registration method does not prove an extension boundary when another public entry point still owns the same traversal and a closed case catalogue. Reviews must trace actual call ownership and demonstrate a materially independent consumer contribution through the same contract.
