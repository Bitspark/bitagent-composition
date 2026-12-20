import assert from 'node:assert/strict';
import test from 'node:test';
import { runWithProvider } from '../src/index.mjs';

test('runWithProvider closes the runtime instance after the callback', async () => {
  let closed = false;
  const result = await runWithProvider(async () => ({ close: async () => { closed = true; } }), {}, async () => 'ok');
  assert.equal(result, 'ok');
  assert.equal(closed, true);
});

test('runWithProvider closes the runtime instance after a failed callback', async () => {
  let closed = false;
  await assert.rejects(() => runWithProvider(async () => ({ close: async () => { closed = true; } }), {}, async () => { throw new Error('case failed'); }));
  assert.equal(closed, true);
});
