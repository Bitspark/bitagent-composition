# Composition verification is deliberately a pure Phase 1 package. It does not
# fetch sources, install dependencies, execute provider code, or write archives.

The pure operations validate the versioned lock, bundle-request, bundle-manifest,
bundle-result, and audit-report forms. Planning validates the pick dependency
graph and interface claims without running package scripts.

```text
node bin/bitagent-bundle.mjs lock verify --file lock.json
node bin/bitagent-bundle.mjs plan --options request.json
node bin/bitagent-bundle.mjs verify --manifest manifest.json --result result.json
node bin/bitagent-bundle.mjs inspect --manifest manifest.json
node bin/bitagent-bundle.mjs audit --config audit.json
```

Materialization, archive creation, sandboxing, and provider-runtime bundle
opening are later phases. The CLI reports `compose` as unavailable instead of
claiming to have produced a bundle.
