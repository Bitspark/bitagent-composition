# Reproducibility and source-selection policy

This document defines the reproducibility boundary for composition bundles. It
keeps source identity, build observations, and runtime guarantees distinct.

## Git identity

Version 1 accepts Git object IDs only as lower-case, 40-character SHA-1 values.
The `sha256:` form remains the content-digest form used for locks, trees,
archives, and files. A SHA-256 Git repository is therefore refused by the v1
reader instead of being silently truncated or treated as a SHA-1 commit. A
future Git SHA-256 extension must add an explicit algorithm and update every
commit-bearing field together, including picks, interface requirements, tool
identity, results, and manifests.

## Reproducibility modes

The reproducibility mode is a semantic classification. It complements the
wire-level output modes (`source`, `runtime`, and `runtime-and-source`).

* `portable-source` (the `source` output mode) contains the locked source blobs and deterministic archive
  metadata. It does not install dependencies, build, or run tests.
* `host-runtime` (the current `runtime` and `runtime-and-source` modes) contains outputs produced on the observed build host. The
  manifest records machine facts and limitations. Observing a host does not
  pin that host, so `environmentPinned` is true only when an executor and
  toolchain identity are explicitly fixed and verified.
* `pinned-runtime` is reserved for a build that records and verifies the
  executor image and toolchain digests. A runtime archive without those
  identities remains `host-runtime` even when its ZIP bytes are deterministic.

Deterministic archive bytes are an independent property. They do not imply
that a later build, or a consumer process, has the same operating system,
toolchain, dependency cache, network, or external programs.

## Runtime platform scope

The current runtime contract describes one observed host in
`runtime-platform.json`. Linux x64 is the exercised runtime target. Windows
x64 can use the Node and Git composition path, but native dependencies must be
built for Windows and a Unix executable bit does not make a Windows file
runnable. macOS x64, macOS arm64, and Linux arm64 require matching toolchains
and native dependencies and are not exercised by the runtime fixture.

Runtime archives therefore target one operating-system and architecture pair.
The v1 manifest has no variant-selection field for a single archive containing
several platform builds. A producer that needs several targets should publish
one runtime archive per target and may attach the same source bundle to each.

## Source-only declarations

The v1 lock has no separate source-only declaration form. Every selected Git
pick therefore supplies both `repository-role.json` and
`.bitagent/targets.json`, including a source-mode request. Source mode still
does not execute those targets. This strict reader rule prevents a lock from
appearing executable while its target declaration is absent. Relaxing it
requires an explicit source-only marker in the lock and a corresponding
contract update.

## Source roots

The sources hand-off maps one pick ID to one directory. Pick IDs must be unique,
and two IDs must not refer to the same canonical directory. The implementation
canonicalizes each existing directory before comparison and rejects aliases
such as a symlink and its target. Reusing a checkout requires an explicit
future sharing contract because otherwise the two picks can have different
locked commits while observing one mutable tree.

## Runtime limitations

The composer can apply its declared command and archive limits while it runs.
It cannot enforce network isolation for a later consumer process. Runtime
manifests therefore state the network and host limitations instead of claiming
that the unpacked program is sandboxed. External programs, consumer commands,
and post-extraction test runs are likewise limitations unless they are
represented by an explicit contract field and verified operation. Bundle
results record the effective network policy and target command names for each
build and test step. The repository provider reports `enforced: false`, because
its package-manager switches are advisory and it does not provide an
operating-system network sandbox.
