# Composition verification has a pure Phase 1 package and a source-only materializer.
# The materializer consumes handed-over clean Git checkouts and writes a verified
# source archive without installing dependencies or executing provider code.

The pure operations validate the versioned lock, bundle-request, bundle-manifest,
bundle-result, and audit-report forms from `bitagent-composition-interface`.
Planning validates the pick dependency graph and interface claims without
running package scripts.

Lock identity is canonical. Git commits are lower-case, object keys use
Unicode UTF-16 code-unit order, and set-like `dependsOn`, `fulfils`, and
`allowedHosts` arrays are sorted before hashing. Each pick declares whether its
role is exclusive. Interface picks declare a version, and every claim must
match both that version and its contract commit when one is supplied.

The request digest is `sha256:` over the validated request's canonical JSON,
including its normalized lock and all requested policies. A missing lock network
policy defaults to `off`, so it is still an explicit upper bound. Request
execution may narrow a `required` policy to an allowlist or `off`, but it may not
broaden `off` or an allowlist. An execution allowlist must be a subset of the
lock allowlist. This makes the lock the authority for what the selected
composition permits.

When a request is supplied to `verify`, its lock digest and `compositionId` must
match the manifest before a result can be accepted. The result's lock digest,
composition identity, and request digest are then checked against the manifest
and request as well.

```text
node bin/bitagent-bundle.mjs lock verify --file lock.json
node bin/bitagent-bundle.mjs plan --options request.json
node bin/bitagent-bundle.mjs verify --manifest manifest.json --result result.json --request request.json
node bin/bitagent-bundle.mjs inspect --manifest manifest.json
node bin/bitagent-bundle.mjs audit --config audit.json
```

The declared typecheck runs TypeScript over `src/index.d.ts` and
`src/phase1.d.ts`, then performs JavaScript syntax checks on the executable
modules. This keeps the public declaration files syntactically and
structurally valid while the implementation remains JavaScript.

Source materialization is intentionally bounded. It requires `mode: "source"`,
network `off`, `installDependencies: false`, and `runTests: false`. It checks each
handed source set against the lock before applying policy and dependency planning,
then checks each source at the lock commit, reads committed Git blobs, sorts archive entries by
UTF-16 path order, writes the lock and manifest, reopens the archive, and writes
a bundle result. Runtime bundles, dependency installation, provider execution,
and test reports remain later phases.

The requested `output.rootDirectory` is the authoritative archive root, including
relative paths with more than one segment. Reopen verification binds the root
manifest and lock to that request. Standalone archive verification identifies the
root pair by the bundle-manifest and lock forms, so component files named
`manifest.json` or `lock.json` cannot become a second root. The ZIP reader also
requires the canonical stored-entry headers, zero archive comments, zero central
directory disk and internal attributes, and an end record at the end of the file.

```text
node bin/bitagent-bundle.mjs compose --options request.json --sources sources.json --out out
node bin/bitagent-bundle.mjs verify --archive out/bundle.zip --into unpacked
```
