# Registered post-archive results

`composeBundleV2Archive` runs its `postArchive` hook after the ZIP has been
written. A hook may return a `bitspark.bundle-materialized/2` pack produced by
a registered kind. The composer canonicalizes that pack, hashes it through the
registry, and writes a sidecar named `<archive>.result.json` by default.

The sidecar has the following envelope.

```json
{
  "form": "bitspark.bundle-post-archive-result/2",
  "archiveDigest": "sha256:...",
  "resultDigest": "sha256:...",
  "result": {
    "form": "bitspark.bundle-materialized/2",
    "kind": "consumer.check/2",
    "facts": [],
    "slots": {}
  }
}
```

`archiveDigest` is the digest of the exact archive bytes the hook received.
`resultDigest` is the registry materialized-pack digest, so the registered
kind identity is included in the result identity. Consumers can verify the
sidecar with `verifyBundleV2PostArchiveResult`. Passing a registry verifies
the materialized-pack digest and normalization. Verification does not invoke a
producer codec.

The hook remains useful as a side-effect operation. Only a returned
materialized v2 pack is persisted as a result record. Other return values are
ignored. A caller that needs a different sidecar location can provide
`postArchiveResultPath`.
