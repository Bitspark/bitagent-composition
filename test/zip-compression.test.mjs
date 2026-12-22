import assert from 'node:assert/strict';
import test from 'node:test';
import { parseZip, writeZip } from '../src/providers/zip-format.mjs';

const payload = Buffer.from('repeated content '.repeat(4000), 'utf8');

test('writeZip uses deterministic deflate and parseZip restores entry bytes', () => {
  const entries = [
    { name: 'plain.txt', bytes: payload, executable: false },
    { name: 'run.sh', bytes: Buffer.from('#!/bin/sh\necho ok\n'), executable: true },
    { name: 'link', bytes: Buffer.from('plain.txt'), type: 'symlink', linkTarget: 'plain.txt' },
  ];
  const first = writeZip(entries);
  const second = writeZip(entries);
  assert.deepEqual(first, second);
  assert.ok(first.length < writeZip(entries, 0, { compression: 'store' }).length);
  const parsed = parseZip(first);
  assert.deepEqual(parsed.map((entry) => entry.name), ['link', 'plain.txt', 'run.sh']);
  assert.deepEqual(parsed.find((entry) => entry.name === 'plain.txt').bytes, payload);
  assert.equal(parsed.find((entry) => entry.name === 'run.sh').executable, true);
  assert.equal(parsed.find((entry) => entry.name === 'link').type, 'symlink');
});

test('parseZip remains backward-readable for stored entries', () => {
  const bytes = writeZip([{ name: 'legacy.txt', bytes: Buffer.from('legacy') }], 0, { compression: 'store' });
  const parsed = parseZip(bytes);
  assert.equal(parsed[0].name, 'legacy.txt');
  assert.equal(parsed[0].bytes.toString('utf8'), 'legacy');
});

