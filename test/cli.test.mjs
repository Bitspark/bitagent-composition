import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { contractFixturePath } from './contract-fixtures.mjs';
import test from 'node:test';
import { digestBundleRequest, parseJson } from '../src/phase1.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(root, 'bin', 'bitagent-bundle.mjs');
const fixture = (name) => contractFixturePath(name);
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' });

test('lock verify prints the canonical versioned digest', () => {
  const result = run('lock', 'verify', '--file', fixture('valid-lock.json'));
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.form, 'bitagent.composition.lock/1');
  assert.match(output.lockDigest, /^sha256:[0-9a-f]{64}$/);
});

test('plan is pure and returns deterministic dependency layers', () => {
  const result = run('plan', '--options', fixture('valid-request.json'));
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.deepEqual(output.plan.layers, [['fixture-interface'], ['fixture-implementation'], ['fixture-harness']]);
});

test('compose is explicit about the Phase 1 boundary', () => {
  const result = run('compose', '--options', fixture('valid-request.json'));
  assert.equal(result.status, 6);
  const output = JSON.parse(result.stdout);
  assert.equal(output.ok, false);
  assert.equal(output.code, 'policy');
});

test('verify binds a result requestDigest when a request is supplied', () => {
  const directory = mkdtempSync(path.join(root, 'test', '.verify-'));
  try {
    const request = parseJson(readFileSync(fixture('valid-request.json'), 'utf8'));
    const result = parseJson(readFileSync(fixture('valid-result.json'), 'utf8'));
    result.requestDigest = digestBundleRequest(request);
    const requestFile = path.join(directory, 'request.json');
    const resultFile = path.join(directory, 'result.json');
    writeFileSync(requestFile, JSON.stringify(request));
    writeFileSync(resultFile, JSON.stringify(result));
    const verified = run('verify', '--manifest', fixture('valid-manifest.json'), '--result', resultFile, '--request', requestFile);
    assert.equal(verified.status, 0, verified.stderr);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('verify rejects a request whose lock identity differs from the manifest', () => {
  const directory = mkdtempSync(path.join(root, 'test', '.verify-'));
  try {
    const request = parseJson(readFileSync(fixture('valid-request.json'), 'utf8'));
    const result = parseJson(readFileSync(fixture('valid-result.json'), 'utf8'));
    request.lock.compositionId = 'different-composition';
    result.requestDigest = digestBundleRequest(request);
    const requestFile = path.join(directory, 'request.json');
    const resultFile = path.join(directory, 'result.json');
    writeFileSync(requestFile, JSON.stringify(request));
    writeFileSync(resultFile, JSON.stringify(result));
    const rejected = run('verify', '--manifest', fixture('valid-manifest.json'), '--result', resultFile, '--request', requestFile);
    assert.notEqual(rejected.status, 0);
    assert.equal(JSON.parse(rejected.stdout).code, 'identity_mismatch');
    assert.match(rejected.stderr, /lockDigest/i);

    const manifest = parseJson(readFileSync(fixture('valid-manifest.json'), 'utf8'));
    manifest.compositionId = 'different-composition';
    const manifestFile = path.join(directory, 'manifest.json');
    writeFileSync(manifestFile, JSON.stringify(manifest));
    const compositionRejected = run('verify', '--manifest', manifestFile, '--result', fixture('valid-result.json'), '--request', fixture('valid-request.json'));
    assert.notEqual(compositionRejected.status, 0);
    assert.equal(JSON.parse(compositionRejected.stdout).code, 'identity_mismatch');
    assert.match(compositionRejected.stderr, /compositionId/i);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('verify rejects a result requestDigest mismatch', () => {
  const directory = mkdtempSync(path.join(root, 'test', '.verify-'));
  try {
    const request = parseJson(readFileSync(fixture('valid-request.json'), 'utf8'));
    const result = parseJson(readFileSync(fixture('valid-result.json'), 'utf8'));
    result.requestDigest = 'sha256:0000000000000000000000000000000000000000000000000000000000000000';
    const requestFile = path.join(directory, 'request.json');
    const resultFile = path.join(directory, 'result.json');
    writeFileSync(requestFile, JSON.stringify(request));
    writeFileSync(resultFile, JSON.stringify(result));
    const rejected = run('verify', '--manifest', fixture('valid-manifest.json'), '--result', resultFile, '--request', requestFile);
    assert.notEqual(rejected.status, 0);
    assert.equal(JSON.parse(rejected.stdout).code, 'identity_mismatch');
    assert.match(rejected.stderr, /requestDigest/i);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
