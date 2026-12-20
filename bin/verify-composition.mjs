#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseJson, verifyResults } from '../src/index.mjs';
const args = process.argv.slice(2);
if (args.length < 2 || args.length > 3 || args.includes('--help')) {
  console.error('usage: bitagent-composition-verify <lock.json> <results.json> [expected-cases.json]');
  process.exit(args.includes('--help') ? 0 : 2);
}
const read = (file) => parseJson(readFileSync(path.resolve(file), 'utf8'), file);
try {
  const lock = read(args[0]);
  const results = read(args[1]);
  const expectedCases = args[2] === undefined ? [] : read(args[2]);
  if (!Array.isArray(results)) throw new TypeError('results JSON must be an array');
  if (!Array.isArray(expectedCases)) throw new TypeError('expected-cases JSON must be an array');
  const check = verifyResults(lock, results, { expectedCases });
  if (!check.ok) { for (const error of check.errors) console.error(error); process.exit(1); }
  console.log(JSON.stringify({ ok: true, lockDigest: check.lockDigest, results: check.results.length }));
} catch (error) { console.error(`${error.message}`); process.exit(1); }
