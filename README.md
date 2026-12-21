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

Locks select immutable Git commits or artifact digests. Picks declare roles, kinds (including `runtime` for lifecycle providers and `composition` for a nested child), interface claims, dependencies, build profiles, and outputs. A composition pick carries a child identity and entrypoint, and its artifact digest must equal the child bundle digest. The canonical lock identity is a `sha256:` digest. Duplicate JSON object keys and unknown contract fields are rejected.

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
to stderr. `compose` writes a deterministic stored ZIP and result, reopens the
temporary archive, and only then publishes the requested archive path.
`verify --archive` checks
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
    "test": { "purpose": "test", "commands": { "any": ["npm", "test"] } }
  },
  "sources": []
}
```

`buildProfile` selects the build or test target for a pick. The request's
`installDependencies` flag runs the `install` target. `runTests` runs the
selected test target. A target's `children` are expanded in declaration order,
and target machine-fact requirements are checked before a command runs.

Runtime output selections use paths relative to the isolated workspace. A
selection with path `.` carries the complete workspace, including installed
packages. Runtime-and-source mode stores runtime files below a `runtime` folder
beside the selected source files. ZIP external attributes preserve executable
bits, and the archive contains `runtime-platform.json` with the build machine
facts. Consumers must execute the unpacked runtime with network disabled. The
composition tool records that boundary and cannot enforce arbitrary operating
system network controls for a later consumer process.

## Nested composition contract

The lock is the parent-to-child selection boundary.

```json
{
  "id": "child",
  "kind": "composition",
  "role": "child-composition",
  "exclusive": true,
  "source": { "type": "artifact", "uri": "file:///child.zip", "digest": "sha256:<child-archive>", "mediaType": "application/zip" },
  "child": {
    "compositionId": "child-composition",
    "bundleId": "child-bundle",
    "bundleDigest": "sha256:<child-archive>",
    "lockDigest": "sha256:<child-lock>",
    "manifestDigest": "sha256:<child-manifest>",
    "entrypoint": "provider"
  }
}
```

`composeBundle` verifies the child archive, copies its sealed entries below the
parent component, and adds a `children` record plus aliases such as
`child/provider` to the parent manifest. The composition materializer exports
`verifyMaterializedBundle({ root, request, bundleDigest })` for a verifier that
already has the parent archive proof. The provider runtime consumes that verifier
through this SPI.

```ts
export type BundleOpenRequest = {
  entrypoint: string;
  child?: string;
  expected?: Partial<BundleIdentity>;
};

export function openNestedBundle<TAccount = unknown>(
  source: BundleSource,
  verify: BundleVerifier,
  request: BundleOpenRequest & { child: string },
): Promise<Opened<TAccount>>;
```

The composition verifier supplies child identity and entrypoint paths. The
provider runtime validates them, loads the child module, and owns its `open` and
`end` lifecycle. A family harness supplies the verifier and adapts the opened
value to its own contract.

## Validation

```text
npm test
npm run typecheck
```

Tests cover duplicate-key rejection, canonical digesting, dependency order and
cycles, interface claims, repository-target validation, runtime installation
and test execution, executable ZIP entries, deterministic ZIP creation, archive
reopening, and strict shared schemas. A runner remains responsible for handing
compose the declared source folders and machine facts.
