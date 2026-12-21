import assert from 'node:assert/strict';
import test from 'node:test';
import { digestLock, validateLock } from '../src/index.mjs';

test('root package exports the pure composition surface', () => {
  assert.equal(typeof validateLock, 'function');
  assert.equal(typeof digestLock, 'function');
});
