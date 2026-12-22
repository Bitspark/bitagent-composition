import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseZip, writeZip } from '../src/providers/zip-format.mjs';

test('ZIP entries are Unix-made and preserve executable metadata in ordinary unzip', () => {
  const archive = writeZip([
    { name: 'bin/run.sh', bytes: Buffer.from('#!/bin/sh\necho ok\n'), executable: true },
    { name: 'plain.txt', bytes: Buffer.from('plain\n'), executable: false },
    { name: 'link', bytes: Buffer.from('plain.txt'), type: 'symlink', linkTarget: 'plain.txt' },
  ]);
  const modes = new Map();
  let central = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  while (central >= 0) {
    const nameLength = archive.readUInt16LE(central + 28);
    const name = archive.subarray(central + 46, central + 46 + nameLength).toString('utf8');
    modes.set(name, { madeBy: archive.readUInt16LE(central + 4), mode: archive.readUInt32LE(central + 38) >>> 16 });
    central = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), central + 46 + nameLength);
  }
  assert.deepEqual(modes, new Map([
    ['bin/run.sh', { madeBy: 0x0314, mode: 0o100755 }],
    ['link', { madeBy: 0x0314, mode: 0o120777 }],
    ['plain.txt', { madeBy: 0x0314, mode: 0o100644 }],
  ]));
  assert.equal(parseZip(archive).find((entry) => entry.name === 'bin/run.sh')?.executable, true);

  const legacy = Buffer.from(archive);
  const firstCentral = legacy.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  legacy.writeUInt16LE(20, firstCentral + 4);
  assert.equal(parseZip(legacy).find((entry) => entry.name === 'bin/run.sh')?.executable, true);

  const unzip = spawnSync('unzip', ['-v'], { encoding: 'utf8' });
  if (unzip.error !== undefined) return;
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-zip-unix-'));
  try {
    const archivePath = path.join(directory, 'bundle.zip');
    const unpacked = path.join(directory, 'unpacked');
    writeFileSync(archivePath, archive);
    const extracted = spawnSync('unzip', ['-q', archivePath, '-d', unpacked], { encoding: 'utf8' });
    assert.equal(extracted.status, 0, extracted.stderr);
    assert.equal(statSync(path.join(unpacked, 'bin', 'run.sh')).mode & 0o111, 0o111);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
