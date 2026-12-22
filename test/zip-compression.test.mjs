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

test('parseZip accepts an empty deflate entry', () => {
  const parsed = parseZip(writeZip([{ name: 'empty.txt', bytes: Buffer.alloc(0) }]));
  assert.equal(parsed[0].bytes.length, 0);
});

test('parseZip bounds deflate expansion by the declared entry size', () => {
  const bytes = writeZip([{ name: 'bomb.txt', bytes: Buffer.from('x'.repeat(100_000)) }]);
  // Keep the compressed payload and CRC intact, but claim a one-byte output.
  // The reader must reject the stream during inflation instead of allocating
  // the full expansion and only noticing the mismatch afterwards.
  const local = bytes.indexOf(Buffer.from('bomb.txt'));
  const central = bytes.lastIndexOf(Buffer.from('bomb.txt'));
  assert.ok(local > 0);
  assert.ok(central > 0);
  bytes.writeUInt32LE(1, local - 30 + 22);
  bytes.writeUInt32LE(1, central - 46 + 24);
  assert.throws(() => parseZip(bytes), /could not be decompressed|archive is malformed/u);
});

