import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { verifyBundleManifestV2 } from '../src/v2/verify.mjs';

const digest = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const zeroDigest = `sha256:${'0'.repeat(64)}`;

test('v2 verification names every file difference and retains structured details', () => {
  const expectedA = Buffer.from('ok');
  const expectedB = Buffer.from('target');
  const expectedC = Buffer.from('run');
  const manifest = {
    form: 'bitspark.bundle-manifest/2',
    root: zeroDigest,
    lockDigest: zeroDigest,
    kinds: [
      { name: 'fixture.file/1', version: '1.0.0', digest: zeroDigest },
      { name: 'fixture.link/1', version: '1.0.0', digest: zeroDigest },
      { name: 'fixture.script/1', version: '1.0.0', digest: zeroDigest },
    ],
    files: [
      { path: 'a.txt', size: expectedA.length, sha256: digest(expectedA), kind: 'fixture.file/1', producer: { kind: 'fixture.file/1', path: [] }, origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'def456' }, role: 'output', type: 'file', executable: false },
      { path: 'b.link', size: expectedB.length, sha256: digest(expectedB), kind: 'fixture.link/1', producer: { kind: 'fixture.link/1', path: [] }, origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'ghi789' }, role: 'output', type: 'symlink', target: 'bin/tool', executable: false },
      { path: 'c.sh', size: expectedC.length, sha256: digest(expectedC), kind: 'fixture.script/1', producer: { kind: 'fixture.script/1', path: [] }, origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'jkl012' }, role: 'output', type: 'file', executable: true },
    ],
  };
  const actual = new Map([
    ['a.txt', { bytes: Buffer.from('bad'), type: 'file', executable: false }],
    ['b.link', { bytes: expectedB, type: 'file', target: 'other/tool', executable: false }],
    ['c.sh', { bytes: expectedC, type: 'file', executable: false }],
  ]);

  assert.throws(() => verifyBundleManifestV2(manifest, actual), (error) => {
    assert.equal(error.code, 'manifest_invalid');
    assert.match(error.message, /a\.txt: size differs/);
    assert.match(error.message, /a\.txt: digest differs/);
    assert.match(error.message, /b\.link: type differs/);
    assert.match(error.message, /b\.link: target differs/);
    assert.match(error.message, /c\.sh: executable mark differs/);
    assert.deepEqual(error.details.differences.map((difference) => difference.kind), ['size', 'digest', 'type', 'target', 'executable']);
    return true;
  });
});

