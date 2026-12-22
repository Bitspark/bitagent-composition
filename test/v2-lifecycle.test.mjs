import assert from 'node:assert/strict';
import test from 'node:test';
import {
  RegisteredDataPackRegistry,
  createLifecycleStepCodec,
  lifecycleDeclaration,
  lifecycleExecutionCapability,
  lifecycleOperations,
  registerLifecycleStep,
  registerLifecycleSteps,
} from '../src/v2/index.mjs';

const digest = (last) => `sha256:${last.repeat(64).slice(0, 64)}`;

test('consumer-owned install, build, and test kinds run through the registered lifecycle SPI', async () => {
  const seen = [];
  const registry = new RegisteredDataPackRegistry({ capabilityBindings: [{
    capability: lifecycleExecutionCapability,
    acquire: () => ({
      async run({ operation, node }) {
        seen.push({ operation, kind: node.kind });
        return { kind: node.kind, facts: [['status', `${operation}:done`], ...node.facts.filter(([name]) => name !== 'operation')], slots: node.slots };
      },
    }),
  }] });
  registerLifecycleSteps(registry, [
    { kind: 'consumer.install/2', operation: lifecycleOperations.install, digest: digest('1') },
    { kind: 'consumer.build/2', operation: lifecycleOperations.build, digest: digest('2') },
    { kind: 'consumer.test/2', operation: lifecycleOperations.test, digest: digest('3') },
  ]);
  try {
    const outputs = await Promise.all([
      registry.compose(lifecycleDeclaration('consumer.install/2', 'install')),
      registry.compose(lifecycleDeclaration('consumer.build/2', 'build')),
      registry.compose(lifecycleDeclaration('consumer.test/2', 'test')),
    ]);
    assert.deepEqual(seen.map(({ operation }) => operation).sort(), ['build', 'install', 'test']);
    assert.deepEqual(outputs.map((value) => value.facts.find(([name]) => name === 'status')?.[1]).sort(), ['build:done', 'install:done', 'test:done']);
  } finally {
    registry.close();
  }
});

test('a consumer can supply its own lifecycle implementation and preserve recursive child materializations', async () => {
  const seen = [];
  const registry = new RegisteredDataPackRegistry();
  registerLifecycleStep(registry, {
    kind: 'consumer.install.custom/2',
    operation: 'install',
    digest: digest('4'),
    run: async ({ node, context, operation }) => {
      seen.push({ path: context.path, operation });
      return { kind: node.kind, facts: [['status', 'installed']], slots: node.slots };
    },
  });
  registerLifecycleStep(registry, {
    kind: 'consumer.build.custom/2',
    operation: 'build',
    digest: digest('5'),
    run: async ({ node, context }) => {
      seen.push({ path: context.path });
      return { kind: node.kind, facts: [['status', 'built']], slots: node.slots };
    },
  });
  try {
    const child = lifecycleDeclaration('consumer.install.custom/2', 'install');
    const root = lifecycleDeclaration('consumer.build.custom/2', 'build', [], { inputs: [child] });
    const result = await registry.compose(root);
    assert.equal(result.facts[0][1], 'built');
    assert.equal(result.slots.inputs[0].facts[0][1], 'installed');
    assert.deepEqual(seen.map(({ path }) => path), [['inputs', 0], []]);
  } finally {
    registry.close();
  }
});

test('the lifecycle operation is declared data and mismatches are refused before consumer code runs', async () => {
  const registry = new RegisteredDataPackRegistry();
  let called = false;
  registerLifecycleStep(registry, {
    kind: 'consumer.test.mismatch/2',
    operation: 'test',
    digest: digest('6'),
    run: async () => { called = true; },
  });
  try {
    await assert.rejects(() => registry.compose(lifecycleDeclaration('consumer.test.mismatch/2', 'build')), (error) => error?.code === 'lifecycle_operation_mismatch');
    assert.equal(called, false);
  } finally {
    registry.close();
  }
});

test('lifecycle codec can be used directly by a consumer without the registry helper', async () => {
  const codec = createLifecycleStepCodec({ operation: 'inspect', run: ({ node }) => ({ kind: node.kind, facts: node.facts, slots: node.slots }) });
  const node = { kind: 'consumer.inspect/2', facts: [['operation', 'inspect']], slots: {} };
  const output = await codec.compose(node, {}, { operation: 'compose', path: [], signal: new AbortController().signal });
  assert.deepEqual(output, node);
});
