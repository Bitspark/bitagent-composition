import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { composeBundle } from '../src/providers/repository-composition.mjs';
import { createBundleRequest, createLock, digestLock, validateLock } from '../src/data/model.mjs';

const commit = '0123456789abcdef0123456789abcdef01234567';

function lockWithPicks(picks) {
  return createLock({
    compositionId: 'reproducibility-policy',
    family: 'policy',
    product: 'policy',
    picks,
    policy: { network: 'off' },
  });
}

test('v1 rejects an untagged Git SHA-256 commit instead of treating it as SHA-1', async () => {
  const pick = {
    id: 'source',
    role: 'source',
    kind: 'interface',
    version: '1.0.0',
    exclusive: true,
    source: {
      type: 'git',
      repository: 'Bitspark/source',
      url: 'https://example.invalid/source.git',
      commit,
    },
  };
  const lock = lockWithPicks([pick]);
  const sha256Commit = `sha256:${'a'.repeat(64)}`;
  const { digest: ignoredDigest, ...undigestedLock } = lock;
  assert.throws(
    () => validateLock({ ...undigestedLock, picks: [{ ...pick, source: { ...pick.source, commit: sha256Commit } }] }),
    (error) => error?.code === 'source_invalid' && /40-character lowercase commit/i.test(error.message),
  );
});

test('source hand-off rejects two pick IDs that resolve to one directory', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-reproducibility-roots-'));
  try {
    const lock = lockWithPicks([
      {
        id: 'first', role: 'first', kind: 'interface', version: '1.0.0', exclusive: true,
        source: { type: 'git', repository: 'Bitspark/first', url: 'https://example.invalid/first.git', commit },
      },
      {
        id: 'second', role: 'second', kind: 'implementation', version: '1.0.0', exclusive: true,
        source: { type: 'git', repository: 'Bitspark/second', url: 'https://example.invalid/second.git', commit },
      },
    ]);
    const request = createBundleRequest({
      lock,
      expectedLockDigest: digestLock(lock),
      output: {
        archivePath: 'bundle.zip', format: 'zip', mode: 'source',
        includeEvidence: false, includeTestReports: false, rootDirectory: 'bundle',
      },
      build: {
        installDependencies: false, runTests: false, failOnTestFailure: true,
        cleanCheckout: true, cachePolicy: 'disabled', sourceDateEpoch: 0,
      },
      verification: {
        verifyGitCommit: true, verifyTreeDigest: false,
        verifyInterfaceClaims: true, reopenArchive: true,
      },
      execution: { network: 'off' },
    });
    const sources = {
      form: 'bitagent.composition.sources/1',
      lockDigest: digestLock(lock),
      sources: [{ pickId: 'first', root: directory }, { pickId: 'second', root: directory }],
    };
    await assert.rejects(
      () => composeBundle({ request, sources, outDirectory: directory }),
      (error) => error?.code === 'source_selection_invalid' && /canonical|same directory|reuse/i.test(error.message),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
