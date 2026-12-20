import assert from 'node:assert/strict';
import test from 'node:test';
import { createLock, createResult, lockDigest, runWithProvider, verifyResults, withLockDigest } from '../src/index.mjs';
const picks = {
  contract: { repository: 'https://github.com/Bitspark/triple-store-one-interface', commit: 'a'.repeat(40), version: '0.3.2' },
  harness: { repository: 'https://github.com/Bitspark/triple-store-one-harness', commit: 'b'.repeat(40) },
};
test('lock digest covers nested selections and is stable', () => {
  const lock = withLockDigest(createLock({ product: 'store-one', picks, inputs: { kernel: 'none' } }));
  assert.match(lock.digest, /^[0-9a-f]{64}$/);
  assert.equal(lockDigest(lock), lock.digest);
  const changed = withLockDigest(createLock({ product: 'store-one', picks, inputs: { kernel: 'candidate-a' } }));
  assert.notEqual(changed.digest, lock.digest);
});
test('verification accepts complete results for one lock', () => {
  const lock = withLockDigest(createLock({ product: 'store-one', picks }));
  const results = [
    createResult({ lockDigest: lock.digest, case: 'list', variant: 'whole', outcome: 'passed', evidence: 'contract' }),
    createResult({ lockDigest: lock.digest, case: 'load', outcome: 'not-run', evidence: 'implementation', details: { reason: 'no provider' } }),
  ];
  assert.deepEqual(verifyResults(lock, results, { expectedCases: ['list/whole', 'load'] }), { ok: true, errors: [], results, lockDigest: lock.digest });
});
test('verification rejects mismatched, duplicate, and missing results', () => {
  const lock = withLockDigest(createLock({ product: 'store-one', picks }));
  const result = createResult({ lockDigest: 'c'.repeat(64), case: 'list', outcome: 'passed', evidence: 'contract' });
  const check = verifyResults(lock, [result, result], { expectedCases: ['list', 'load'] });
  assert.equal(check.ok, false);
  assert.equal(check.errors.some((error) => error.includes('belongs to')), true);
  assert.equal(check.errors.some((error) => error.includes('duplicate')), true);
  assert.equal(check.errors.some((error) => error.includes('missing result for load')), true);
});

test('runWithProvider closes the runtime instance after the callback', async () => {
  let closed = false;
  const result = await runWithProvider(async () => ({ close: async () => { closed = true; } }), {}, async () => 'ok');
  assert.equal(result, 'ok');
  assert.equal(closed, true);
});
