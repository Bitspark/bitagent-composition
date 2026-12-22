import assert from 'node:assert/strict';
import test from 'node:test';
import { repositoryCapabilityRequirements, validateRepositoryCapabilities } from '../src/providers/repository/capabilities.mjs';

const capabilities = Object.fromEntries(Object.entries(repositoryCapabilityRequirements).map(([name, methods]) => [name, Object.fromEntries(methods.map((method) => [method, () => undefined]))]));

test('repository capability validation accepts a complete provider binding', () => {
  assert.equal(validateRepositoryCapabilities(capabilities), capabilities);
});

test('repository capability validation names a missing group or method', () => {
  assert.throws(() => validateRepositoryCapabilities({}), /repository capability git is required/);
  const missingMethod = Object.fromEntries(Object.entries(capabilities).map(([name, methods]) => [name, { ...methods }]));
  delete missingMethod.commands.run;
  assert.throws(() => validateRepositoryCapabilities(missingMethod), /repository capability commands\.run is required/);
});
