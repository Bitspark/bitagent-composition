# Composition verification is deliberately a pure Phase 1 package. It does not
# fetch sources, install dependencies, execute provider code, or write archives.

The pure operations validate the versioned lock, bundle-request, bundle-manifest,
bundle-result, and audit-report forms. Planning validates the pick dependency
graph and interface claims without running package scripts.

Lock identity is canonical. Git commits are lower-case, object keys use
Unicode UTF-16 code-unit order, and set-like `dependsOn`, `fulfils`, and
`allowedHosts` arrays are sorted before hashing. Each pick declares whether its
role is exclusive. Interface picks declare a version, and every claim must
match both that version and its contract commit when one is supplied.

```text
node bin/bitagent-bundle.mjs lock verify --file lock.json
node bin/bitagent-bundle.mjs plan --options request.json
node bin/bitagent-bundle.mjs verify --manifest manifest.json --result result.json
node bin/bitagent-bundle.mjs inspect --manifest manifest.json
node bin/bitagent-bundle.mjs audit --config audit.json
```

Materialization, archive creation, sandboxing, and provider-runtime bundle
opening are later phases. The CLI reports `compose` as unavailable instead of
claiming to have produced a bundle. Main runs retain their current forms until
a later migration.
