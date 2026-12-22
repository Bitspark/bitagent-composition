import assert from 'node:assert/strict';
import test from 'node:test';
import { createShippedRepositoryProvider } from '../src/providers/repository/v2.mjs';
import { repositoryArtifactKind, repositoryManifestKind } from '../src/codecs/repository-bundle-provider.mjs';

test('shipped repository provider supplies the general compose and verify toolchain', async () => {
  const calls = [];
  const provider = createShippedRepositoryProvider({
    request: { id: 'request' },
    sources: { checkout: 'source' },
    outDirectory: 'out',
    compose: async (input) => { calls.push(['compose', input]); return { result: { status: 'succeeded', archive: { sha256: 'sha256:' + 'c'.repeat(64), bytes: 12, manifestDigest: 'sha256:' + 'd'.repeat(64) } }, manifest: { components: [{ id: 'component' }] }, archivePath: 'bundle.zip' }; },
    verify: async (input) => { calls.push(['verify', input]); return { form: 'verified', ok: true }; },
  });
  const result = await provider.compose({ context: { signal: 'signal' }, meta: { operation: 'compose' } });
  assert.equal(result.archive.kind, repositoryArtifactKind);
  assert.equal(result.manifest.kind, repositoryManifestKind);
  assert.equal(calls[0][0], 'compose');
  const checked = await provider.decompose({ archive: result.archive, context: { signal: 'signal' } });
  assert.equal(checked.facts[0][1], 'verified');
  assert.equal(calls[1][0], 'verify');
});
