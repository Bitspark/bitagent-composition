import assert from 'node:assert/strict';
import test from 'node:test';
import { DataPackError, DataPackRegistry } from '@bitspark/bitagent-composition';
import { createConsumerRegistry, declaration, groupKind, isNamedRegistryError, leafKind, failingKind } from './consumer-v2/consumer.mjs';

const leaf = (name) => declaration(leafKind, [['name', name]]);
const group = (...members) => declaration(groupKind, [['name', 'consumer-root']], { members });

test('external consumer fixture imports only package exports and composes nested kinds', async () => {
  const registry = createConsumerRegistry();
  const input = group(leaf('a'), group(leaf('b'), leaf('c')));
  const materialized = await registry.compose(input);
  assert.deepEqual(materialized, input);
  assert.equal(registry.hash(input, 'logical'), registry.hash({ ...input, slots: { members: [input.slots.members[0], input.slots.members[1]] } }, 'logical'));
  const logical = await registry.decompose(materialized);
  assert.deepEqual(logical, input);
  registry.close();
});

test('external consumer fixture receives deterministic recipe identity independent of object order', async () => {
  const registry = createConsumerRegistry();
  const left = group(leaf('a'), leaf('b'));
  const right = { slots: { members: [leaf('a'), leaf('b')] }, facts: [['name', 'consumer-root']], kind: groupKind };
  assert.equal(registry.hash(left, 'logical'), registry.hash(right, 'logical'));
  assert.deepEqual(await registry.compose(left), await registry.compose(right));
  registry.close();
});

test('external consumer fixture reports named refusal and cleans up after failure', async () => {
  let cleanups = 0;
  const registry = createConsumerRegistry({ cleanup: () => { cleanups += 1; } });
  await assert.rejects(registry.compose(declaration(failingKind)), (error) => {
    assert.equal(error.code, 'materialization_failed');
    return /consumer refusal/.test(error.message);
  });
  assert.equal(cleanups, 1);
  await assert.rejects(registry.compose(declaration('consumer.fixture.unknown/2')), (error) => isNamedRegistryError(error, 'kind_unknown'));
  registry.close();
});

test('external consumer fixture rejects recursive cycles before codec invocation', async () => {
  const registry = createConsumerRegistry();
  const cyclic = group(leaf('a'));
  cyclic.slots.members.push(cyclic);
  await assert.rejects(registry.compose(cyclic), (error) => error instanceof DataPackError && error.code === 'bundle_cycle');
  registry.close();
});