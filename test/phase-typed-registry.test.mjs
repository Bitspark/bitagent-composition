import assert from 'node:assert/strict';
import test from 'node:test';
import { BundleRegistry, capability } from '../src/index.mjs';

const declaration = (kind, facts = [], slots = {}) => ({ kind, facts, slots });

const leafContract = {
  kind: 'phase.leaf/1',
  logical: { ports: {}, unknownPorts: 'reject' },
  materialized: { ports: {}, unknownPorts: 'reject' },
};

const parentContract = {
  kind: 'phase.parent/1',
  logical: {
    ports: { children: { min: 1, max: 'many', ordering: 'ordered', expectedKinds: ['phase.leaf/1'] } },
    unknownPorts: 'reject',
  },
  // The materializer has a stronger cardinality guarantee than the logical
  // declaration. Both phases still carry the same named child list here.
  materialized: {
    ports: { children: { min: 1, max: 1, ordering: 'ordered', expectedKinds: ['phase.leaf/1'] } },
    unknownPorts: 'reject',
  },
};

test('phase contracts validate logical and materialized packs independently', async () => {
  const registry = new BundleRegistry();
  try {
    registry.register('phase.leaf/1', {
      compose(pack) { return { kind: pack.kind, facts: pack.facts, slots: pack.slots }; },
      decompose(pack) { return { kind: pack.kind, facts: pack.facts, slots: pack.slots }; },
    }, leafContract);
    registry.register('phase.parent/1', {
      compose(pack) { return { kind: pack.kind, facts: pack.facts, slots: pack.slots }; },
      decompose(pack) { return { kind: pack.kind, facts: pack.facts, slots: pack.slots }; },
    }, parentContract);

    const logical = declaration('phase.parent/1', [], {
      children: [declaration('phase.leaf/1', [['id', 'a']]), declaration('phase.leaf/1', [['id', 'b']])],
    });
    // Two logical children are valid, while the materialized phase requires
    // one. The registry must reject the returned materialized pack at the
    // materialized boundary rather than silently accepting logical rules.
    await assert.rejects(() => registry.compose(logical), (error) => error?.code === 'materialization_invalid');
    const oneChild = declaration('phase.parent/1', [], {
      children: [declaration('phase.leaf/1', [['id', 'a']])],
    });
    const result = await registry.compose(oneChild);
    assert.equal(result.slots.children.length, 1);
  } finally {
    registry.close();
  }
});

test('node metadata carries operation and recursive path to factories and codecs', async () => {
  const registry = new BundleRegistry();
  const seen = [];
  try {
    const codec = {
      compose(pack, context, meta) {
        context.context();
        seen.push(['compose', meta.operation, [...meta.path], meta.signal === context.context().signal]);
        return { kind: pack.kind, facts: pack.facts, slots: pack.slots };
      },
      decompose(pack, context, meta) {
        context.context();
        seen.push(['decompose', meta.operation, [...meta.path], meta.signal === context.context().signal]);
        return { kind: pack.kind, facts: pack.facts, slots: pack.slots };
      },
    };
    const contexts = {
      compose(scope, meta) { seen.push(['compose-context', [...meta.path], meta.signal === scope.signal]); return scope.output; },
      decompose(scope, meta) { seen.push(['decompose-context', [...meta.path], meta.signal === scope.signal]); return scope.input; },
    };
    registry.register('phase.meta/1', codec, contexts);
    registry.register('phase.meta-root/1', {
      compose(pack) { return { kind: pack.kind, facts: pack.facts, slots: pack.slots }; },
      decompose(pack) { return { kind: pack.kind, facts: pack.facts, slots: pack.slots }; },
    });

    const logical = declaration('phase.meta-root/1', [], { child: [declaration('phase.meta/1')] });
    // The root has no registered schema, so its child is accepted. The child
    // is registered with the default schema and receives a recursive path.
    const materialized = await registry.compose(logical);
    await registry.decompose(materialized);
    assert.ok(seen.some((entry) => entry[0] === 'compose-context' && entry[1].length === 2 && entry[1][0] === 'child' && entry[1][1] === 0));
    assert.ok(seen.some((entry) => entry[0] === 'compose' && entry[2].length === 2 && entry[2][0] === 'child' && entry[2][1] === 0));
    assert.ok(seen.some((entry) => entry[0] === 'decompose-context' && entry[1].length === 2 && entry[1][0] === 'child' && entry[1][1] === 0));
    assert.ok(seen.filter((entry) => entry[0].endsWith('context')).every((entry) => entry[entry.length - 1] === true));
  } finally {
    registry.close();
  }
});

test('typed capabilities are cached once per operation by token identity', async () => {
  const token = capability('test-capability');
  let created = 0;
  const countingToken = capability('counted');
  const registry = new BundleRegistry({ capabilityProviders: new Map([
    [token, () => ({ created: true })],
    [countingToken, () => { created += 1; return { created }; }],
  ]) });
  try {
    await registry.withOperation((operation) => {
      const first = operation.acquire(token);
      const second = operation.acquire(token);
      assert.equal(first, second);
      assert.equal(operation.acquire(countingToken), operation.acquire(countingToken));
    });
    assert.equal(created, 1);
    await registry.withOperation((operation) => {
      assert.notEqual(operation.acquire(token), operation.acquire(countingToken));
    });
    assert.equal(created, 2);
    await registry.withOperation((operation) => {
      assert.deepEqual(operation.acquire(token), { override: true });
      assert.throws(() => operation.acquire(countingToken), (error) => error?.code === 'capability_unbound');
    }, { capabilityProviders: new Map([[token, () => ({ override: true })]]) });
  } finally {
    registry.close();
  }
});

test('registry scope factories receive the caller AbortSignal and cancellation is enforced', async () => {
  const controller = new AbortController();
  const calls = [];
  const registry = new BundleRegistry({
    scopeFactory: {
      openOperation(options) {
        calls.push(options.signal);
        const controller = new AbortController();
        if (options.signal?.aborted) controller.abort(options.signal.reason);
        else options.signal?.addEventListener('abort', () => controller.abort(options.signal.reason), { once: true });
        const scope = {
          signal: controller.signal,
          acquire() { throw new Error('unused'); },
          defer() {},
          async close() {},
        };
        return scope;
      },
    },
  });
  try {
    registry.register('phase.cancel/1', {
      async compose(pack, context, meta) {
        await new Promise((resolve) => {
          if (meta.signal.aborted) resolve();
          else meta.signal.addEventListener('abort', resolve, { once: true });
        });
        return { kind: pack.kind, facts: pack.facts, slots: pack.slots };
      },
    });
    const pending = registry.compose(declaration('phase.cancel/1'), { signal: controller.signal });
    controller.abort(new Error('stop'));
    await assert.rejects(() => pending, (error) => error?.code === 'operation_cancelled');
    assert.equal(calls[0], controller.signal);
  } finally {
    registry.close();
  }
});

test('registry waits for sibling codecs before deferred cleanup after failure', async () => {
  const registry = new BundleRegistry();
  let slowFinished = false;
  let cleanupObserved = false;
  try {
    registry.register('phase.fail-sibling/1', {
      async compose() { throw new Error('sibling failed'); },
    });
    registry.register('phase.slow-sibling/1', {
      async compose(pack, context) {
        context.context().defer(() => { cleanupObserved = slowFinished; });
        await new Promise((resolve) => setTimeout(resolve, 25));
        slowFinished = true;
        return { kind: pack.kind, facts: pack.facts, slots: pack.slots };
      },
    });
    registry.register('phase.sibling-root/1', {
      compose(pack) { return { kind: pack.kind, facts: pack.facts, slots: pack.slots }; },
    });
    await assert.rejects(() => registry.compose(declaration('phase.sibling-root/1', [], {
      children: [declaration('phase.fail-sibling/1'), declaration('phase.slow-sibling/1')],
    })), (error) => error?.code === 'materialization_failed');
    assert.equal(slowFinished, true);
    assert.equal(cleanupObserved, true);
  } finally {
    registry.close();
  }
});
