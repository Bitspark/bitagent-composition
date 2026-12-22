import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { verifyBundleManifestV2 } from '../src/v2/verify.mjs';
import { createShippedRepositoryProvider } from '../src/providers/repository/v2.mjs';
import { repositoryProviderBundleKind } from '../src/codecs/repository-bundle-provider.mjs';

const digest = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
const descriptor = (name, bytes) => ({ path: name, size: bytes.length, sha256: digest(bytes), kind: repositoryProviderBundleKind, producer: { kind: repositoryProviderBundleKind, path: [] }, origin: { type: 'handed', name, digest: digest(bytes) }, role: 'input', type: 'file', executable: false });

test('v2 verifier accepts an explicit handed origin with a byte digest', () => {
  const bytes = Buffer.from('handed\n');
  const manifest = {
    form: 'bitspark.bundle-manifest/2',
    root: digest(Buffer.from('root')),
    lockDigest: digest(Buffer.from('lock')),
    kinds: [{ name: repositoryProviderBundleKind }],
    files: [],
    inputs: [descriptor('request.txt', bytes)],
  };
  assert.doesNotThrow(() => verifyBundleManifestV2(manifest, { outputs: new Map(), inputs: new Map([['request.txt', { bytes }]]) }));
});

test('shipped v2 refuses a declared handed input that is missing or has a different digest', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bitagent-v2-handed-input-'));
  const source = path.join(root, 'source');
  const handed = path.join(root, 'handed.txt');
  mkdirSync(source, { recursive: true });
  writeFileSync(path.join(source, 'README.md'), 'source\n');
  writeFileSync(handed, 'actual\n');
  try {
    git(source, ['init', '--quiet']);
    git(source, ['config', 'user.email', 'handoff@example.invalid']);
    git(source, ['config', 'user.name', 'Handoff']);
    git(source, ['add', '.']);
    git(source, ['commit', '--quiet', '-m', 'source']);
    const commit = git(source, ['rev-parse', 'HEAD']);
    const base = { picks: [{ id: 'component', role: 'implementation', kind: 'repository', source: { repository: 'fixture/repository', commit } }] };
    const missing = createShippedRepositoryProvider({ request: { lock: { ...base, inputs: [{ name: 'request.txt', digest: digest(Buffer.from('expected\n')), mediaType: 'text/plain' }] } }, sources: { sources: [{ pickId: 'component', root: source }] }, outDirectory: path.join(root, 'missing') });
    await assert.rejects(() => missing.compose({ node: { kind: repositoryProviderBundleKind, facts: [], slots: {} } }), (error) => error?.code === 'input_missing');
    const mismatch = createShippedRepositoryProvider({ request: { lock: { ...base, inputs: [{ name: 'request.txt', digest: digest(Buffer.from('expected\n')), mediaType: 'text/plain' }] } }, sources: { sources: [{ pickId: 'component', root: source }], inputs: [{ name: 'request.txt', root: handed }] }, outDirectory: path.join(root, 'mismatch') });
    await assert.rejects(() => mismatch.compose({ node: { kind: repositoryProviderBundleKind, facts: [], slots: {} } }), (error) => error?.code === 'input_digest_mismatch');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
