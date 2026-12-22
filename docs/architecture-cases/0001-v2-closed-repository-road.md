# AC-BITAGENT-001: Repository composition closes the kind boundary

Status: substantially corrected under issue 9. The v2 registered-kind path now owns
recursive traversal, identity, operation lifetime, archive metadata, provenance,
and codec refusal boundaries. The v1 repository composer remains a compatibility
path with repository-specific policy and is not the extension surface for new
kinds.

Scope: `bitagent-composition`, including `src/v2/registry.mjs`,
`src/v2/archive.mjs`, `src/v2/verify.mjs`, `src/providers/bundle-registry.mjs`,
and `src/providers/repository-composition.mjs`.

## Rules involved

This case involves [AC-09](https://github.com/Bitspark/platform/blob/main/docs/concepts/architectural-correctness.md#ac-09) and [AC-11](https://github.com/Bitspark/platform/blob/main/docs/concepts/architectural-correctness.md#ac-11).

AC-09 required one extension surface for independently supplied bundle kinds.
AC-11 required the agnostic recursive mechanism to live in one layer while
repository, lifecycle, archive, package, and reporting meanings remain provider
owned.

## Intended boundary

The v2 registry owns declaration normalization, canonical identity, recursive
traversal, cycle rejection, operation lifetime, cancellation, and cache scope.
A registered kind owns the meaning of its facts and the codec that transforms its
children. Typed capabilities supply repository, workspace, command, archive,
and artifact authority through explicit operation scopes.

The archive and manifest layers own the wire representation and codec-free
verification. They preserve producer paths, file origins, package ownership,
step evidence, executable metadata, and the entry accounting policy without
loading the producer implementations.

## Issue 9 qualification checkpoint

The following table records the seventeen requested guarantees. A guarantee is
qualified when the registered-kind path has an executable regression test. A
compatibility path can remain under migration without changing the v2 boundary.

| Need | Owner | Qualification |
| --- | --- | --- |
| 1. Archive files identify their producing kind | Archive provider and registered producer metadata | Qualified. Each file carries a declaration producer path and derived kind. |
| 2. Repository-at-commit reading is replaceable | Repository-reader kind and operation capability | Qualified for v2. The reader is consumer supplied and commit identity is checked. |
| 3. Install, build, and test are consumer supplied | Lifecycle kinds and typed capabilities | Qualified at the registered lifecycle SPI. The legacy repository road remains compatible code. |
| 4. Build inputs stay distinct from outputs | Lifecycle and manifest projection | Pending. The current v2 manifest records producer and origin, while explicit input/output roles still need to be merged with that provenance model. |
| 5. Consumer steps run from the command line with lock, manifest, and archive output | v2 CLI and registered step declarations | Partially qualified. The CLI writes the three bundle records, while named step input still needs to be exposed as a first-class command-line option. |
| 6. The bundle records the steps it passed through | Manifest step projection | Qualified. Steps are ordered, normalized, kind identified, and carry credential/address evidence. |
| 7. A post-archive failure cannot leave a finished-looking archive | Archive staging and publication boundary | Qualified. Publication uses a same-directory temporary file and removes a newly published archive after post-publication refusal. |
| 8. Post-archive output remains tied to the archive | Archive result sidecar | Qualified. The result envelope contains the archive digest and result digest and is removed with a failed publication. |
| 9. Kind digest has an enforceable meaning | Registration and lock identity | Qualified as an explicit claim. Trusted loaders can compare the declared digest with independently obtained implementation bytes. |
| 10. Unpacked and archive verification retain useful detail | Codec-free v2 verification and v1 tree verifier | Qualified. Mismatch reports identify missing, extra, type, size, digest, target, and executable differences. |
| 11. One exported name exists for each kind | Provider package and registry | Qualified. The v2 repository provider exports `repositoryProviderBundleKind`; the legacy name is not accepted by the v2 registry. |
| 12. Runnable parts have a shipped general provider | Lifecycle and repository provider adapters | Qualified. General provider implementations ship with the library and consumer-owned bindings remain replaceable. |
| 13. Runtime files record their source | Manifest origin records | Qualified. Committed files identify pick, commit, and blob. Named step files identify their registered step. |
| 14. Installed packages record identity and file ownership | Manifest package projection | Qualified. Address, name, version, integrity, and sorted owned files are validated. |
| 15. Steps record credential and address evidence without secrets | Step evidence normalization | Qualified. Credential use and reached addresses are explicit, with unknown states represented without credential material. |
| 16. Every archive entry is accounted for | Archive entry policy and verifier | Qualified. Payload entries must be manifest files and the three declared metadata entries are the only permitted outside entries. |
| 17. Kind refusal codes reach the caller unchanged | Registry refusal boundary and CLI | Qualified. Explicit codec refusal codes propagate without generic wrapping. |

## Remaining correction

Need 4 and the named-step portion of need 5 are the remaining issue 9 slice. They
must be added as registered data and CLI projection. They must not be added as a
closed repository case list or as special traversal in `DataPackRegistry`.

The v1 repository composer may continue to own its historical lock, Git,
lifecycle, runtime-output, test-report, platform, and archive policy while it is
used for v1 compatibility. New provider behavior belongs behind the v2 registry
and its capability contracts.

## Assessment lesson

A public registration method does not prove an extension boundary when another
public entry point owns the same traversal or a closed case catalogue. Reviews
must trace actual call ownership and demonstrate an independent consumer kind
through the same contract. The v2 tests include consumer supplied codecs and
capabilities to make that boundary executable.

Side: codex
Role: reviewer
Expects: review