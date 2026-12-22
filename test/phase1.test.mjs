import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { contractFixturePath } from './contract-fixtures.mjs';
import test from 'node:test';
import {
  parseJson,
  canonicalJson,
  digestLock,
  digestBundleRequest,
  validateLock,
  validateBundleRequest,
  validateBundleManifest,
  validateBundleResult,
  validateAuditReport,
  planComposition,
  createLock,
  createBundleRequest,
  createBundleManifest,
  createBundleResult,
  createAuditReport,
  validateRepositoryRole,
  validateRepositoryTargets,
} from '../src/data/model.mjs';

const readFixture = (name) => parseJson(readFileSync(contractFixturePath(name), 'utf8'), name);

function validLock() {
  return readFixture('valid-lock.json');
}

test('parseJson rejects duplicate object keys before canonicalization', () => {
  assert.throws(() => parseJson('{"pick":1,"pick":2}', 'duplicate-fixture'), /duplicate/i);
});

test('canonicalJson sorts object keys while preserving array order', () => {
  assert.equal(canonicalJson({ z: 1, a: { y: 2, b: 3 }, list: [2, 1] }), '{"a":{"b":3,"y":2},"list":[2,1],"z":1}');
});

test('locks require lowercase commits and sort set-like arrays', () => {
  const lock = validLock();
  lock.picks[0].source.commit = lock.picks[0].source.commit.toUpperCase();
  assert.throws(() => validateLock(lock), /lowercase|commit|source/i);
  const sortedLock = validLock();
  sortedLock.picks[2].dependsOn.reverse();
  const checked = validateLock(sortedLock);
  assert.deepEqual(checked.picks[2].dependsOn, ['fixture-implementation', 'fixture-interface']);
});

test('runtime picks are accepted as a distinct non-interface kind', () => {
  const lock = validLock();
  lock.picks[2].kind = 'runtime';
  assert.doesNotThrow(() => validateLock(lock));
});

test('consumer output selection requires an explicit run profile', () => {
  const lock = validLock();
  lock.picks[0].runOutput = 'package';
  assert.throws(() => validateLock(lock), /runOutput requires runProfile/);
});

test('repository roles accept domain-owned lower-kebab names', () => {
  const role = validateRepositoryRole({ schema: 'bitspark.repository-role/v1', role: 'contract-one-interface', serves: ['triple-store-one'], uses: [] });
  assert.equal(role.role, 'contract-one-interface');
  assert.throws(() => validateRepositoryRole({ schema: 'bitspark.repository-role/v1', role: 'ContractOne', serves: [], uses: [] }), /lower-kebab/i);
});

test('set-like ordering does not alter the lock digest', () => {
  const first = createLock(validLock());
  const secondInput = validLock();
  secondInput.picks[2].dependsOn.reverse();
  secondInput.picks[1].fulfils.reverse();
  const second = createLock(secondInput);
  assert.equal(first.digest, second.digest);
});

test('valid lock has a sha256 digest and a dependency plan', () => {
  const lock = validLock();
  validateLock(lock);
  const digest = digestLock(lock);
  assert.match(digest, /^sha256:[0-9a-f]{64}$/);
  const plan = planComposition(lock);
  assert.deepEqual(plan.order, ['fixture-interface', 'fixture-implementation', 'fixture-harness']);
  assert.deepEqual(plan.layers, [
    ['fixture-interface'],
    ['fixture-implementation'],
    ['fixture-harness'],
  ]);
});

test('planner rejects dependency cycles', () => {
  const lock = validLock();
  lock.picks[0].dependsOn = ['fixture-harness'];
  assert.throws(() => planComposition(lock), /cycle/i);
});

test('planner rejects an unsatisfied interface claim', () => {
  const lock = validLock();
  lock.picks[1].fulfils[0].interface = 'missing-interface';
  assert.throws(() => validateLock(lock), /interface/i);
});

test('lock rejects role collisions and interface contract mismatches', () => {
  const duplicateRole = validLock();
  duplicateRole.picks[2].role = duplicateRole.picks[1].role;
  assert.throws(() => validateLock(duplicateRole), /role|duplicate/i);

  const wrongContract = validLock();
  wrongContract.picks[1].fulfils[0].contractCommit = 'dddddddddddddddddddddddddddddddddddddddd';
  assert.throws(() => validateLock(wrongContract), /interface|contract/i);

  const wrongVersion = validLock();
  wrongVersion.picks[1].fulfils[0].version = '2.0.0';
  assert.throws(() => validateLock(wrongVersion), /version|interface/i);
});

test('versioned request, manifest, result, and audit fixtures validate', () => {
  const request = readFixture('valid-request.json');
  const manifest = readFixture('valid-manifest.json');
  const result = readFixture('valid-result.json');
  const audit = readFixture('valid-audit.json');
  assert.equal(validateBundleRequest(request).form, 'bitagent.composition.bundle-request/1');
  assert.equal(validateBundleManifest(manifest).form, 'bitagent.composition.bundle/1');
  assert.equal(validateBundleResult(result).form, 'bitagent.composition.bundle-result/1');
  assert.equal(validateAuditReport(audit).form, 'bitagent.composition.audit-report/1');
});

test('bundle manifest file entries require an executable boolean', () => {
  const manifest = readFixture('valid-manifest.json');
  manifest.components = [{ pickId: 'fixture-runtime', role: 'fixture-runtime', kind: 'runtime', outputRoots: ['fixture-runtime'] }];
  manifest.files = [{ path: 'fixture-runtime/entry.mjs', size: 1, sha256: `sha256:${'0'.repeat(64)}`, kind: 'runtime', executable: true }];
  assert.doesNotThrow(() => validateBundleManifest(manifest));

  const missing = structuredClone(manifest);
  delete missing.files[0].executable;
  assert.throws(() => validateBundleManifest(missing), /executable/i);

  const wrongType = structuredClone(manifest);
  wrongType.files[0].executable = 'true';
  assert.throws(() => validateBundleManifest(wrongType), /executable/i);
});

test('request identity is canonical and lock policy is the network upper bound', () => {
  const request = readFixture('valid-request.json');
  const first = digestBundleRequest(request);
  const reorderedInput = readFixture('valid-request.json');
  const reordered = { execution: reorderedInput.execution, output: reorderedInput.output, lock: reorderedInput.lock, form: reorderedInput.form, verification: reorderedInput.verification, build: reorderedInput.build };
  assert.equal(first, digestBundleRequest(reordered));

  const forbidden = readFixture('valid-request.json');
  forbidden.execution.network = 'allowlist';
  forbidden.execution.allowedHosts = ['registry.example'];
  assert.throws(() => validateBundleRequest(forbidden), /broader|lock policy|allowlist/i);

  const scoped = readFixture('valid-request.json');
  scoped.lock.policy = { network: 'allowlist', allowedHosts: ['registry.example', 'git.example'] };
  scoped.execution.network = 'allowlist';
  scoped.execution.allowedHosts = ['git.example'];
  assert.doesNotThrow(() => validateBundleRequest(scoped));
  scoped.execution.allowedHosts = ['outside.example'];
  assert.throws(() => validateBundleRequest(scoped), /outside|allowlist/i);
});

test('a lock without a policy defaults to network off', () => {
  const request = readFixture('valid-request.json');
  delete request.lock.policy;
  request.execution.network = 'off';
  delete request.execution.allowedHosts;
  assert.doesNotThrow(() => validateBundleRequest(request));

  const required = structuredClone(request);
  required.execution.network = 'required';
  assert.throws(() => validateBundleRequest(required), /broader|lock policy/i);

  const allowlisted = structuredClone(request);
  allowlisted.execution.network = 'allowlist';
  allowlisted.execution.allowedHosts = ['registry.example'];
  assert.throws(() => validateBundleRequest(allowlisted), /broader|lock policy/i);
});

test('strict validators reject unknown fields and malformed digests', () => {
  const lock = validLock();
  lock.unexpected = true;
  assert.throws(() => validateLock(lock), /unknown|unexpected|property/i);

  const result = readFixture('valid-result.json');
  result.lockDigest = 'not-a-digest';
  assert.throws(() => validateBundleResult(result), /digest/i);
});

test('repository target secrets use exact-record uniqueness', () => {
  const targets = readFixture('valid-repository-targets.json');
  const target = targets.targets.test;
  target.requires = {
    secrets: [
      { use: 'packages', command: 0, tool: 'npm', reach: 'registry.example:443' },
      { use: 'packages', command: 1, tool: 'npm', reach: 'registry.example:443' },
    ],
  };
  assert.doesNotThrow(() => validateRepositoryTargets(targets));
  target.requires.secrets.push({ ...target.requires.secrets[0] });
  assert.throws(() => validateRepositoryTargets(targets), /duplicate secret/i);
});

test('bundle requests reject a lock with a stale embedded digest', () => {
  const request = readFixture('valid-request.json');
  request.lock.digest = 'sha256:0000000000000000000000000000000000000000000000000000000000000000';
  assert.throws(() => validateBundleRequest(request), /lock_digest_mismatch|canonical lock digest/i);
});

test('legacy lock and result forms are not accepted as Phase 1 forms', () => {
  assert.throws(() => validateLock({ schema: 'bitagent-composition/lock', version: 1, product: 'old', picks: {} }), /unknown|bitagent\.composition\.lock\/1/);
  assert.throws(() => validateBundleResult({ schema: 'bitagent-composition/result', version: 1 }), /unknown|bitagent\.composition\.bundle-result\/1/);
});

test('constructors create validated versioned records', () => {
  const lock = createLock(validLock());
  assert.equal(lock.form, 'bitagent.composition.lock/1');
  assert.match(digestLock(lock), /^sha256:[0-9a-f]{64}$/);

  const requestFixture = readFixture('valid-request.json');
  const request = createBundleRequest(requestFixture);
  assert.equal(request.form, 'bitagent.composition.bundle-request/1');

  const manifest = createBundleManifest(readFixture('valid-manifest.json'));
  assert.equal(manifest.form, 'bitagent.composition.bundle/1');
  const result = createBundleResult(readFixture('valid-result.json'));
  assert.equal(result.form, 'bitagent.composition.bundle-result/1');
  const audit = createAuditReport(readFixture('valid-audit.json'));
  assert.equal(audit.form, 'bitagent.composition.audit-report/1');
});
