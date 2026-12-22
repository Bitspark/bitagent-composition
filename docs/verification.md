# Composition verification has a pure Phase 1 package and a bundle materializer.
# The materializer consumes handed-over clean Git checkouts and writes a verified
# source or runtime archive without modifying those checkouts.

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
`src/data/model.d.ts`, then performs JavaScript syntax checks on the executable
modules. This keeps the public declaration files syntactically and
structurally valid while the implementation remains JavaScript.

Source materialization is intentionally bounded. It requires `mode: "source"`,
network `off`, `installDependencies: false`, and `runTests: false`. It checks each
handed source set against the lock before applying policy and dependency planning,
then checks each source at the lock commit, reads committed Git blobs, sorts archive entries by
UTF-16 path order, writes the lock and manifest, reopens the archive, and writes
a bundle result.

Runtime materialization accepts `runtime` and `runtime-and-source`. It copies the
locked Git blobs into an isolated workspace for each pick. The repository's
`bitspark.repository-targets/v1` declaration is the build SPI.

When that declaration lists a target source, composition resolves exactly one
handed-over lock pick by repository address and validated repository role. It
copies the tracked files into `.bitagent/target-sources/<id>` in the isolated
workspace and sets the declared `pathVariable` to that directory for install,
build, test, and run commands. Missing or ambiguous matches are refused, and no
network checkout is performed.

```json
{
  "targets": {
    "install": { "purpose": "build", "commands": { "any": ["npm", "ci"] } },
    "build": { "purpose": "build", "commands": { "any": ["npm", "run", "build"] } },
    "test": { "purpose": "test", "commands": { "any": ["npm", "test"] } }
  }
}
```

The lock pick supplies `buildProfile` and `outputs`. The bundle request supplies
`installDependencies` and `runTests`. Composition invokes the selected target,
captures step evidence, and copies each declared output path into the archive.
With `includeTestReports`, it also writes one deterministic JSON report per
component under `reports/`, with manifest kind `test-report`. The report records
the test count and each command's status, stdout, and stderr, so verification
does not require a second test run.
An output path of `.` carries the complete workspace, which includes packages
installed by the declared install target. `runtime-and-source` keeps the source
tree beside the runtime tree. The materializer preserves Git executable modes
and executable modes reported by the built workspace. A symlink is followed only
when it resolves inside that workspace, and the copied archive entry remains a
regular file.

Runtime archives contain `runtime-platform.json` with the machine facts used for
the build. `verify --archive` reads it before extracting and compares the
recorded operating system and CPU architecture with the machine running the
verification command. A mismatch names the fact and both values, and no files
are extracted. This catches a cross-platform runtime before a native program
fails. The unpacked runtime is intended for network-off execution. The
materializer cannot impose an operating-system firewall on a later consumer, so
the consumer remains responsible for enforcing that boundary. The runtime
archive and result record this platform binding and the selected output roots.

The two ZIP surfaces have independent format identities. A generic declaration
archive has `bundle-archive.json.form = bitspark.bundle-archive/1` and stores the
canonical declaration plus files below `bundle/`. A repository composition
archive has a root `manifest.json` whose form is
`bitagent.composition.bundle/1`, beside the composition lock and selected
runtime or source files. A reader must select the parser from these identities,
not infer it from a file name alone.

Composition applies bounded resource policy before materialization. A single
Git blob is limited to 256 MiB, each source pick to 65,535 tracked files and
512 MiB of committed bytes. ZIP input size is checked from file metadata before
archive bytes are loaded, and input/output entry and ZIP32 limits are checked
again while parsing or writing. These limits are deliberate
ZIP32 and in-memory bounds. Larger bundles require a future streaming or ZIP64
contract rather than silently bypassing the limits.

Recursive bundle declarations use the generic registry contract. The registry
resolves every named slot before calling its registered kind
implementation. It passes the implementation the validated `[name, value]` fact
tuples and a map of session-local child handles. Each handle
contains a `path` and materialization `facts`. Recipe addresses include the
kind, canonical declaration facts, and child recipe addresses, so the same
implementation handles a leaf or an arbitrarily deep parent. A returned path or
materialization fact cannot silently change the recipe address.

The registry rejects declaration cycles, unknown kinds, unsafe output trees, and
invalid materialization facts. Implementations write through the scoped output
capability supplied in `BundleContext`. The registry copies each successful
output into its recipe directory and reuses completed or in-flight recipes for
the lifetime of the registry. The registry session owns those directories and
must remain open while a caller consumes a returned bundle.

Source-mode Git picks may select `source.subdirectory`. The materializer reads
only tracked committed files below that repository-relative folder, preserves
their repository paths below the component root, records the folder in the
manifest component, and computes `sourceDigest` from that selected file set.
Missing or empty selections are refused. Such picks are source-only and do not
require `.bitagent/targets.json`. Lock inputs are handed over through the
versioned sources form, verified against their lock digests, and recorded as
`input` files without component commit identity. A refusal is written as a
failed bundle result and no archive is published.

The command-line refusal categories have stable process exits. Schema and
identity errors use 2, graph errors 3, build errors 4, output errors 5, policy
errors 6, archive errors 7, unpacked-tree differences 8, and a requested
feature that is not available in this contract uses 9. The failed result keeps
the versioned diagnostic code. The manifest tool version comes from package
metadata, with `BITAGENT_TOOL_VERSION` available to release packaging when the
tool is built from a source tree.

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
