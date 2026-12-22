import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';
import {
  parseJson,
  planComposition,
  validateAuditReport,
  validateBundleManifest,
  validateBundleDeclaration,
  validateBundleRequest,
  validateBundleResult,
  validateCompositionSources,
  validateDataPackContract,
  validateLock,
  validateMachineFactValues,
  validateMachineFacts,
  validateRepositoryRole,
  validateRepositoryTargets,
  validateVerifiedBundle,
  targetRequirementsSatisfied,
} from '../src/data/model.mjs';

const fixtureRoot = path.dirname(path.dirname(fileURLToPath(import.meta.resolve('@bitspark/bitagent-composition-interface/fixtures/valid/valid-lock.json'))));
const read = (file) => readFileSync(path.join(fixtureRoot, file), 'utf8');

function validateByForm(value) {
  if (value.form === undefined && value.schema === undefined && value.kind !== undefined && value.facts !== undefined && value.slots !== undefined) return validateBundleDeclaration(value);
  switch (value.form ?? value.schema) {
    case 'bitagent.composition.lock/1': return validateLock(value);
    case 'bitagent.composition.bundle-request/1': return validateBundleRequest(value);
    case 'bitagent.composition.bundle/1': return validateBundleManifest(value);
    case 'bitagent.composition.bundle-result/1': return validateBundleResult(value);
    case 'bitagent.composition.audit-report/1': return validateAuditReport(value);
    case 'bitagent.composition.sources/1': return validateCompositionSources(value);
    case 'bitagent.composition.verified-bundle/1': return validateVerifiedBundle(value);
    case 'bitspark.repository-role/v1': return validateRepositoryRole(value);
    case 'bitspark.repository-targets/v1': return validateRepositoryTargets(value);
    case 'bitspark.machine-facts/v1': return validateMachineFacts(value);
    case 'bitspark.machine-fact-values/v1': return validateMachineFactValues(value);
    case 'bitspark.bundle-kind-contract/1': return validateDataPackContract(value);
    case 'bitspark.bundle-manifest/2':
      if (!Array.isArray(value.kinds) || !Array.isArray(value.files) || !/^sha256:[0-9a-f]{64}$/.test(value.root) || !/^sha256:[0-9a-f]{64}$/.test(value.lockDigest)) throw new Error('invalid bundle manifest v2 fixture');
      return value;
    case 'bitspark.bundle-archive/2':
      if (value.format !== 'zip' || !Array.isArray(value.files) || value.entryPolicy?.payloadPrefix !== 'bundle/' || !Array.isArray(value.entryPolicy?.outsideManifest)) throw new Error('invalid bundle archive v2 fixture');
      return value;
    case 'bitspark.bundle-declaration/2':
    case 'bitspark.bundle-materialized/2':
      if (typeof value.kind !== 'string' || !Array.isArray(value.facts) || value.slots === null || typeof value.slots !== 'object' || Array.isArray(value.slots)) throw new Error('invalid recursive v2 pack fixture');
      return value;
    case 'bitspark.bundle-kind-registration/2':
      if (typeof value.name !== 'string' || typeof value.version !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(value.digest)) throw new Error('invalid v2 kind registration fixture');
      return value;
    case 'bitspark.bundle-lock/2':
      if (!/^sha256:[0-9a-f]{64}$/.test(value.root) || !Array.isArray(value.kinds) || !/^sha256:[0-9a-f]{64}$/.test(value.digest)) throw new Error('invalid v2 lock fixture');
      return value;
    case 'bitspark.bundle-post-archive-result/2':
      if (!/^sha256:[0-9a-f]{64}$/.test(value.archiveDigest) || !/^sha256:[0-9a-f]{64}$/.test(value.resultDigest) || value.result?.form !== 'bitspark.bundle-materialized/2') throw new Error('invalid v2 post-archive result fixture');
      return value;
    default: throw new Error(`no reader for ${value.form ?? value.schema}`);
  }
}

test('all shared valid fixtures pass their contract reader', () => {
  for (const file of readdirSync(path.join(fixtureRoot, 'valid')).filter((name) => name.endsWith('.json'))) {
    const value = parseJson(read(`valid/${file}`), file);
    assert.doesNotThrow(() => validateByForm(value), file);
    if (value.form === 'bitagent.composition.lock/1') assert.doesNotThrow(() => planComposition(value), file);
  }
});

test('all shared invalid fixtures produce their declared refusal', () => {
  const expected = JSON.parse(read('expect.json'));
  for (const [file, refusal] of Object.entries(expected)) {
    assert.throws(() => {
      const value = parseJson(read(file), file);
      if (file.endsWith('dependency-cycle.json') || file.endsWith('missing-dependency.json')) {
        planComposition(value);
      } else {
        validateByForm(value);
      }
    }, (error) => error?.code === refusal.code, file);
  }
});

test('runner target requirements compare declared machine facts', () => {
  const targets = JSON.parse(read('valid/valid-repository-targets.json'));
  const target = targets.targets.test;
  assert.equal(targetRequirementsSatisfied(target, { node: '24.21.0' }), true);
  assert.equal(targetRequirementsSatisfied(target, { node: '23.9.0' }), false);
  assert.equal(targetRequirementsSatisfied({ purpose: 'test', commands: { any: ['node'] }, requires: { facts: [{ name: 'executor', equals: 'local' }] } }, { executor: 'remote' }), false);
});

test('runner target requirement extensions match the shared form', () => {
  const targets = JSON.parse(read('valid/valid-repository-target-requirements.json'));
  const target = targets.targets.build;
  assert.equal(target.args, true);
  assert.equal(target.argsRequired, true);
  assert.deepEqual(target.requires.secrets[0], { use: 'packages', command: 0, tool: 'npm', reach: 'npm.pkg.github.com:443' });
  assert.deepEqual(target.requires.needs[0], { program: 'node' });
  assert.doesNotThrow(() => validateRepositoryTargets(targets));
  assert.throws(() => validateRepositoryTargets({ ...targets, targets: { build: { ...target, argsRequired: true, args: false } } }), (error) => error?.code === 'schema_invalid');
});

test('requirements accept optional facts and versioned program needs', () => {
  const target = {
    purpose: 'test',
    commands: { any: ['node', '--version'] },
    requires: {
      facts: [{ name: 'node', atLeast: '20.0.0', optional: true }],
      needs: [{ program: 'node', version: '20.0.0', optional: true }],
    },
  };
  const targets = { form: 'bitspark.repository-targets/v1', sources: [], targets: { test: target } };
  assert.doesNotThrow(() => validateRepositoryTargets(targets));
  assert.equal(targetRequirementsSatisfied(target, {}), true);
  assert.equal(targetRequirementsSatisfied(target, { node: '20.0.0' }), true);
  assert.equal(targetRequirementsSatisfied({ ...target, requires: { ...target.requires, facts: [{ name: 'node', atLeast: '20.0.0' }] } }, {}), false);
  assert.throws(() => validateRepositoryTargets({ ...targets, targets: { test: { ...target, requires: { facts: [{ name: 'node', atLeast: '20.0.0', optional: 'yes' }] } } } }), (error) => error?.code === 'schema_invalid');
  assert.throws(() => validateRepositoryTargets({ ...targets, targets: { test: { ...target, requires: { needs: [{ program: 'node', version: '' }] } } } }), (error) => error?.code === 'schema_invalid');
});
