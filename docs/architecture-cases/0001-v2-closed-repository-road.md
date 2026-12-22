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
| 1. Archive files identify their producing kind | Archive provider and registered producer metadata | Qualified. Each file carries a declaration producer path and derived kind, and the shipped archive is checked against that binding before extraction. |
| 2. Repository-at-commit reading is replaceable | Repository-reader kind and operation capability | Qualified for the registered reader kind. The reader is consumer supplied and commit identity is checked. The shipped repository runner still has a direct-Git compatibility path and does not claim to replace that reader capability. |
| 3. Install, build, and test are consumer supplied | Lifecycle kinds and typed capabilities | Qualified at the registered lifecycle SPI. The legacy repository road remains compatible code. |
| 4. Build inputs stay distinct from outputs | Lifecycle and manifest projection | Qualified. A part's committed source files remain beside generated outputs so the unpacked part can run. Separately handed repositories and files are mounted through declared paths and archived under `bundle-inputs/`; the generic archive verifier rejects role collisions and mismatches. |
| 5. Consumer steps run from the command line with lock, manifest, and archive output | v2 CLI and registered step declarations | Qualified. The CLI writes the three bundle records, executes each named registered kind in order, gathers consumer-supplied capability bindings, and propagates codec refusal codes unchanged. |
| 6. The bundle records the steps it passed through | Manifest step projection | Qualified. Steps are ordered, normalized, kind identified, and carry explicit observed or unknown credential/address evidence. |
| 7. A post-archive failure cannot leave a finished-looking archive | Archive staging and publication boundary | Qualified. Publication uses a same-directory temporary file and removes a newly published archive after post-publication refusal. |
| 8. Post-archive output remains tied to the archive | Archive result sidecar | Qualified. The result envelope contains the archive digest and result digest and is removed with a failed publication. |
| 9. Kind digest has an enforceable meaning | Registration and lock identity | Qualified as an explicit claim. Trusted loaders can compare the declared digest with independently obtained implementation bytes. |
| 10. Unpacked and archive verification retain useful detail | Codec-free v2 verification and v1 tree verifier | Qualified. The v2 CLI verifies unpacked trees and archives, archive extraction preserves metadata entries for a second tree check, and mismatch reports identify missing, extra, type, size, digest, target, and executable differences. |
| 11. One exported name exists for each kind | Provider package and registry | Qualified. The v2 repository provider exports `repositoryProviderBundleKind`; the legacy name is not accepted by the v2 registry. |
| 12. Runnable parts have a shipped general provider | Lifecycle and repository provider adapters | Qualified. The shipped provider runs install, build, and test without version-one composition, emits a self-verifying archive, and supports running the unpacked part. Consumer-owned bindings remain replaceable. |
| 13. Runtime files record their source | Manifest origin records | Qualified. Committed files identify pick, commit, and blob. Changed and generated files identify the lifecycle step that produced them, including per-step changed-path attribution. |
| 14. Installed packages record identity and file ownership | Manifest package projection | Qualified. Address, name, version, integrity, and sorted owned files are validated. |
| 15. Steps record credential and address evidence without secrets | Step evidence normalization | Qualified with a provider-owned limitation. The shipped repository provider has no command-tracing or network-observation surface, so it records explicit `unknown` credential and address states for shipped commands. Target declarations are planning inputs, not runtime evidence. Secret values are never copied. |
| 16. Every archive entry is accounted for | Archive entry policy and verifier | Qualified. Payload entries must be manifest files and the three declared metadata entries are the only permitted outside entries. |
| 17. Kind refusal codes reach the caller unchanged | Registry refusal boundary and CLI | Qualified. Explicit codec refusal codes propagate without generic wrapping. |

## Issue 9 follow-on qualification

The keeper added six follow-on needs after the original seventeen. They are
tracked separately so the original case numbers remain stable.

| Follow-on need | Owner | Qualification |
| --- | --- | --- |
| A run profile with several outputs runs at the pick root when no output is selected | Repository run-profile provider | Qualified. The provider uses the pick root for multi-output profiles, materializes only an explicit named `runOutput`, and refuses a missing named output. |
| Handed build inputs can be omitted from outputs without enumerating every other entry | Repository input/output projection | Qualified. Inputs are validated for presence and locked digest, classified from exact bytes, and stored under a separate archive prefix, so output collection does not need an exclusion list for each input. |
| Build limits are recorded in the bundle | Repository lifecycle provider | Qualified. The manifest records effective timeout, stdout and stderr caps, and network policy globally and on each command record. |
| Commands carry stable named build records | Repository lifecycle provider | Qualified. Records use `<pick>/build/<target>` and `<pick>/test/<target>` names and include status, exit code, duration, output digests, limits, and requirements. |
| The tool records its own version | Repository manifest projection | Qualified. The shipped provider reads the installed package version and emits it under `manifest.metadata.tool`. |
| Requirements can be optional and program needs can name a version | Repository target contract and manifest projection | Qualified with a consumer-contract scope. Target validation accepts optional facts and optional needs, program needs may carry a non-empty version, and shipped command preflight checks facts and program needs before spawning. Address, secret, and repository needs are recorded as explicitly unchecked when this provider has no observation surface. Optional fact absence is satisfied only when explicitly marked optional. This belongs to target declaration validation and consumer satisfaction, not generic registry traversal. |

## Issue 9 correction checkpoint

The follow-up review added four bundler-owned corrections. They are qualified by
focused regression tests on the shipped path.

| Correction | Owner | Qualification |
| --- | --- | --- |
| Ignored and unsafe checkout entries stay out of shipped input collection | Repository workspace projection | Qualified. Workspaces seed from Git-tracked files, reject Gitlinks before copying, and retain lifecycle-generated files. Tracked symlinks are refused by policy while generated symlinks retain their type and target metadata. |
| Archive bytes remain portable and readable | ZIP provider | Qualified. New entries use Unix mode metadata and deterministic deflate, bounded by the declared expansion size. The reader accepts both the new deflated form and legacy stored/DOS-created archives. |
| Empty output roots are explicit | Repository output projection | Qualified. The v1 and v2 providers refuse a declared executable root with no final output entries using a named `output_empty` result rather than publishing an apparently forgotten component. |
| The root reader page is useful without duplicating the manifest | Reader-page generator and report projection | Qualified. The page summarizes identity, commands, requirements, verification instructions, runtime, status, reason, and parsed test-case counts. The full file inventory remains in the manifest. |

## Issue 9 latest correction wave

The next review tried the shipped runner against a real repository. These
corrections keep provider-specific policy in the repository provider while
preserving the registry's generic traversal boundary.

| Correction | Owner | Qualification |
| --- | --- | --- |
| A build target cannot execute installation twice | Repository lifecycle provider | Qualified. The provider computes whether the selected build profile already reaches `install` and suppresses the implicit install step when it does. |
| Unsupported requirement observations do not become false refusals | Repository requirement projection | Qualified. Missing facts and programs still refuse before spawning. Missing program errors name the program. Address, secret, and repository needs are copied only as unchecked summaries without secret values. The v1 preflight has the same named missing-program refusal. |
| Handed files have verifiable origins | Repository input projection and archive verifier | Qualified. Handed files carry a byte digest and optional repository commit/blob identity. Missing and digest-mismatched declarations refuse by input name before build execution. |
| Target-source mounts are inputs | Repository target-source projection | Qualified. A build's mounted repository is archived under `bundle-inputs/` with its own origin and is excluded from component output files. |
| v1 runtime selection is explicit | Legacy repository composer | Qualified. A named `runOutput` selects only that output, an omitted selection retains the pick-root behavior for multiple outputs, dirty checkouts refuse with `source_dirty`, and empty executable outputs refuse with `output_empty`. |

The remaining limits stay behind the registered-kind boundary. The shipped
runner still owns repository-specific Git and process policy, while the generic
registry remains responsible for recursive traversal, identity, operation
lifetime, and capability scoping. The runner's unknown evidence is intentionally
conservative until a provider supplies a real observation surface.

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
