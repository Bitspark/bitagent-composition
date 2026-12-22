import assert from 'node:assert/strict';
import test from 'node:test';
import { RegisteredDataPackRegistry } from '../src/v2/registry.mjs';
import { createRepositoryReaderCodec, repositoryReaderContract } from '../src/codecs/repository-reader.mjs';
import { repositoryReaderCapability, repositoryReaderKind } from '../src/providers/repository/reader.mjs';

const digest = `sha256:${'a'.repeat(64)}`;
const registration = (name) => ({ form: 'bitspark.bundle-kind-registration/2', name, version: '2.0.0', digest, contract: { name: 'bitspark.bundle-kind-contract', version: '1.0.0' }, capabilities: [{ name: 'repository.reader', version: '1.0.0' }] });
const declaration = (kind, facts = [], slots = {}) => ({ form: 'bitspark.bundle-declaration/2', kind, facts, slots });

function readerBinding(seen, label) {
  return {
    capability: repositoryReaderCapability,
    acquire: (scope) => ({
      async read(request) {
        seen.push({ label, request, path: scope.path });
        return { facts: [['source', label]], slots: {} };
      },
    }),
  };
}

test('registered repository reader kind receives a consumer-owned operation reader', async () => {
  const seen = [];
  const registry = new RegisteredDataPackRegistry({ capabilityBindings: [readerBinding(seen, 'consumer-a')] });
  registry.register(registration(repositoryReaderKind), createRepositoryReaderCodec(), repositoryReaderContract());
  const output = await registry.compose(declaration(repositoryReaderKind, [
    ['repository', 'Bitspark/example'],
    ['commit', '0123456789abcdef0123456789abcdef01234567'],
    ['subdirectory', 'packages/reader'],
  ]));
  assert.equal(seen[0].request.repository, 'Bitspark/example');
  assert.equal(seen[0].request.commit, '0123456789abcdef0123456789abcdef01234567');
  assert.equal(seen[0].request.subdirectory, 'packages/reader');
  assert.ok(seen[0].request.signal instanceof AbortSignal);
  assert.deepEqual(output.facts, [
    ['commit', '0123456789abcdef0123456789abcdef01234567'],
    ['repository', 'Bitspark/example'],
    ['source', 'consumer-a'],
    ['subdirectory', 'packages/reader'],
  ]);
  registry.close();
});

test('another consumer can replace the reader without changing the registered codec', async () => {
  const first = [];
  const second = [];
  const register = (seen, label) => {
    const registry = new RegisteredDataPackRegistry({ capabilityBindings: [readerBinding(seen, label)] });
    registry.register(registration(repositoryReaderKind), createRepositoryReaderCodec(), repositoryReaderContract());
    return registry;
  };
  const input = declaration(repositoryReaderKind, [['repository', 'example'], ['commit', 'rev-1']]);
  const left = register(first, 'left');
  const right = register(second, 'right');
  try {
    const [leftPack, rightPack] = await Promise.all([left.compose(input), right.compose(input)]);
    assert.equal(leftPack.facts.find(([name]) => name === 'source')[1], 'left');
    assert.equal(rightPack.facts.find(([name]) => name === 'source')[1], 'right');
    assert.equal(first[0].label, 'left');
    assert.equal(second[0].label, 'right');
  } finally {
    left.close();
    right.close();
  }
});

test('reader output cannot change the declared repository revision', async () => {
  const registry = new RegisteredDataPackRegistry({ capabilityBindings: [{ capability: repositoryReaderCapability, acquire: () => ({ read: async () => ({ facts: [['commit', 'wrong']], slots: {} }) }) }] });
  registry.register(registration(repositoryReaderKind), createRepositoryReaderCodec(), repositoryReaderContract());
  await assert.rejects(() => registry.compose(declaration(repositoryReaderKind, [['repository', 'example'], ['commit', 'rev-1']])), (error) => error?.code === 'materialization_failed' && /changed commit/.test(error.message));
  registry.close();
});

test('reader kind fails clearly when the operation has no reader binding', async () => {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration(repositoryReaderKind), createRepositoryReaderCodec(), repositoryReaderContract());
  await assert.rejects(() => registry.compose(declaration(repositoryReaderKind, [['repository', 'example'], ['commit', 'rev-1']])), (error) => error?.code === 'capability_unbound');
  registry.close();
});

