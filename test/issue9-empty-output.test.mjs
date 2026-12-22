import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRepositoryRegistryV2, createShippedRepositoryProvider } from '../src/providers/repository/v2.mjs';
import { repositoryPickKind, repositoryProviderBundleKind } from '../src/codecs/repository-bundle-provider.mjs';

const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();

test('shipped repository refuses a pick with no produced output files', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bitagent-empty-output-'));
  const source = path.join(root, 'source');
  mkdirSync(source, { recursive: true });
  try {
    git(source, ['init', '--quiet']);
    git(source, ['config', 'user.email', 'empty-output@example.invalid']);
    git(source, ['config', 'user.name', 'Empty output']);
    git(source, ['commit', '--quiet', '--allow-empty', '-m', 'empty']);
    const commit = git(source, ['rev-parse', 'HEAD']);
    const pick = { id: 'empty', role: 'implementation', kind: 'repository', source: { repository: 'fixture/empty', commit } };
    const provider = createShippedRepositoryProvider({
      request: { lock: { picks: [pick] } },
      sources: { sources: [{ pickId: pick.id, root: source }] },
      outDirectory: path.join(root, 'output'),
    });
    const registry = createRepositoryRegistryV2({ provider, implementationDigest: `sha256:${'a'.repeat(64)}` });
    try {
      await assert.rejects(() => registry.compose({
        form: 'bitspark.bundle-declaration/2',
        kind: repositoryProviderBundleKind,
        facts: [],
        slots: {
          lock: [{ form: 'bitspark.bundle-declaration/2', kind: 'bitspark.lock/1', facts: [['id', 'lock']], slots: {} }],
          picks: [{ form: 'bitspark.bundle-declaration/2', kind: repositoryPickKind, facts: [['id', 'empty']], slots: {} }],
        },
      }), (error) => error?.code === 'output_empty' && error?.details?.pickId === 'empty');
    } finally {
      registry.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});