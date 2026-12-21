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

Locks select immutable Git commits or artifact digests. Picks declare roles, kinds (including `runtime` for lifecycle providers), interface claims, dependencies, build profiles, and outputs. The canonical lock identity is a `sha256:` digest. Duplicate JSON object keys and unknown contract fields are rejected.

The library validates every shared form, plans an acyclic dependency graph,
checks selected interface claims, and constructs validated records. Its source
materializer accepts folders handed over by a runner. It does not fetch,
install dependencies, or run candidate tests.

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

`src/index.mjs` is the generic composition surface. Provider lifecycle helpers
belong to `bitagent-provider-runtime` and are intentionally not a dependency of
this package. The old permissive lock and per-case result forms are not
accepted as the new bundle forms.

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
```

Each successful command writes machine-readable JSON to stdout. Diagnostics go
to stderr. `compose` performs source-only materialization with network off,
writes a deterministic stored ZIP and result, reopens the temporary archive,
and only then publishes the requested archive path. `verify --archive` checks
the ZIP, lock, manifest, file hashes, and extraction paths before unpacking.
The verified-bundle proof deliberately contains identity digests only. Consumers
read component folder, repository, and commit identities from the extracted
root `manifest.json`, whose canonical digest is the proof's `manifestDigest`.
This binds component identity to the verified manifest without duplicating a
second component catalogue in the proof form.

## Ownership

- Interfaces own domain types, registries, profiles, and schemas.
- Implementations own domain behavior and their own build declarations.
- Harnesses own executable cases and correctness interpretation.
- Provider runtime owns opening, holding, restoring, observing, and closing.
- Runs repositories own concrete locks, results, reports, pages, and policy.
- This repository owns generic composition validation, dependency planning, and later bundle orchestration through injected adapters. The contract home owns the generic forms.

## Validation

```text
npm test
npm run typecheck
```

Tests cover duplicate-key rejection, canonical digesting, dependency order and
cycles, interface claims, repository-target validation, deterministic ZIP
creation, archive reopening, and strict shared schemas. A runner remains
responsible for handing compose the declared source folders and machine facts.
