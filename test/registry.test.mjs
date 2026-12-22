import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { BundleRegistry, capability, digestBundleDeclaration } from '../src/index.mjs';

const declaration = (kind, facts = [], slots = {}) => ({ kind, facts, slots });

test('filesystem registry rejects persistent semantic cache configuration', () => {
  assert.throws(() => new BundleRegistry({ cachePolicy: 'persistent', cacheStore: { get() {}, set() {} } }), (error) => error.code === 'cache_policy_invalid');
});

test('recursive registry resolves named slots and returns a bundle directory', async () => {
  const registry = new BundleRegistry();
  try {
    const calls = [];
    registry.register('fixture.leaf/1', {
      compose: async (pack, context) => {
        const { facts, slots } = pack;
        calls.push(['leaf', facts, slots]);
        await context.context().writeFile('bundle.txt', Buffer.from(facts.find(([name]) => name === 'value')[1]));
        return { kind: pack.kind, facts, slots };
      },
    });
    registry.register('fixture.parent/1', {
      compose: async (pack, context) => {
        const { facts, slots } = pack;
        calls.push(['parent', facts, slots]);
        assert.deepEqual(Object.keys(slots), ['leaf']);
        await context.context().writeFile('bundle.txt', Buffer.from(facts.find(([name]) => name === 'value')[1]));
        await context.context().copy(slots.leaf[0], 'child');
        await context.context().newContext('nested').writeFile('marker.txt', Buffer.from('scoped'));
        return { kind: pack.kind, facts: [['produced', 'parent']], slots: pack.slots };
      },
    });
    const rootDeclaration = declaration('fixture.parent/1', [['value', 'parent']], { leaf: [declaration('fixture.leaf/1', [['value', 'leaf']])] });
    const output = await registry.compose(rootDeclaration);
    assert.equal(readFileSync(path.join(output.path, 'bundle.txt'), 'utf8'), 'parent');
    assert.equal(readFileSync(path.join(output.path, 'child', 'bundle.txt'), 'utf8'), 'leaf');
    assert.equal(readFileSync(path.join(output.path, 'nested', 'marker.txt'), 'utf8'), 'scoped');
    assert.deepEqual(output.facts, [['produced', 'parent']]);
    assert.deepEqual(calls.map(([kind]) => kind), ['leaf', 'parent']);
  } finally {
    registry.close();
  }
});

test('recipe addresses include facts and named slot recipes independent of object order', () => {
  const leaf = declaration('fixture.leaf/1', [['z', 1], ['a', 2]]);
  const first = declaration('fixture.parent/1', [['z', 1], ['a', 2]], { child: [leaf] });
  const second = declaration('fixture.parent/1', [['a', 2], ['z', 1]], { child: [declaration('fixture.leaf/1', [['a', 2], ['z', 1]])] });
  assert.equal(digestBundleDeclaration(first), digestBundleDeclaration(second));
  const changedSlot = structuredClone(second);
  changedSlot.slots.child[0].facts.find(([name]) => name === 'a')[1] = 3;
  assert.notEqual(digestBundleDeclaration(first), digestBundleDeclaration(changedSlot));
  const changedName = structuredClone(second);
  changedName.slots.other = changedName.slots.child;
  delete changedName.slots.child;
  assert.notEqual(digestBundleDeclaration(first), digestBundleDeclaration(changedName));
});

test('registry reuses a completed recipe and rejects recursive declaration cycles', async () => {
  const registry = new BundleRegistry();
  try {
    let calls = 0;
    registry.register('fixture.leaf/1', {
      async compose(pack, context) {
        const { facts, slots } = pack;
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        await context.context().writeFile('bundle.txt', Buffer.from('leaf'));
        return { kind: pack.kind, facts: [['value', 'same']], slots: pack.slots };
      },
    });
    const leafDeclaration = declaration('fixture.leaf/1', [['value', 'same']]);
    const [first, second] = await Promise.all([registry.compose(leafDeclaration), registry.compose(structuredClone(leafDeclaration))]);
    assert.equal(first, second);
    assert.equal(calls, 1);

    const cycle = declaration('fixture.leaf/1', [['value', 'cycle']]);
    cycle.slots.self = [cycle];
    await assert.rejects(() => registry.compose(cycle), (error) => error.code === 'bundle_cycle');
  } finally {
    registry.close();
  }
});

test('registry does not reuse filesystem handles across un-fingerprinted capability bindings', async () => {
  const token = capability('filesystem-bound-service');
  const registry = new BundleRegistry();
  try {
    let calls = 0;
    registry.register('fixture.bound/1', {
      compose(pack, context) {
        calls += 1;
        const service = context.context().acquire(token);
        context.context().writeFile('source.txt', Buffer.from(service.source));
        return { kind: pack.kind, facts: [['source', service.source]], slots: pack.slots };
      },
    });
    const declarationValue = declaration('fixture.bound/1');
    const first = await registry.compose(declarationValue, { capabilityBindings: [{ capability: token, acquire: () => ({ source: 'A' }) }] });
    const second = await registry.compose(declarationValue, { capabilityBindings: [{ capability: token, acquire: () => ({ source: 'B' }) }] });
    assert.equal(calls, 2);
    assert.deepEqual(first.facts, [['source', 'A']]);
    assert.deepEqual(second.facts, [['source', 'B']]);
    assert.notEqual(first.path, second.path);
    assert.equal(readFileSync(path.join(first.path, 'source.txt'), 'utf8'), 'A');
    assert.equal(readFileSync(path.join(second.path, 'source.txt'), 'utf8'), 'B');
  } finally {
    registry.close();
  }
});

test('registry supports arbitrarily deep recursive declarations', async () => {
  const registry = new BundleRegistry();
  try {
    registry.register('fixture.deep/1', {
      compose: async (pack, context) => {
        const { facts, slots } = pack;
        const depth = facts.find(([name]) => name === 'depth')?.[1] ?? 'leaf';
        await context.context().writeFile('bundle.txt', Buffer.from(String(depth)));
        if (pack.slots.child?.[0] !== undefined) await context.context().copy(pack.slots.child[0], 'child');
        return { kind: pack.kind, facts: pack.facts, slots: pack.slots };
      },
    });
    let nested = declaration('fixture.deep/1', [['depth', 0]]);
    for (let depth = 1; depth <= 32; depth += 1) nested = declaration('fixture.deep/1', [['depth', depth]], { child: [nested] });
    const output = await registry.compose(nested);
    let current = output.path;
    for (let depth = 32; depth >= 1; depth -= 1) {
      current = path.join(current, 'child');
      assert.equal(readFileSync(path.join(current, 'bundle.txt'), 'utf8'), String(depth - 1));
    }
  } finally {
    registry.close();
  }
});

test('bundle declarations reject duplicate fact names', () => {
  const registry = new BundleRegistry();
  registry.register('fixture.leaf/1', { compose: () => { throw new Error('unreachable'); } });
  const duplicate = declaration('fixture.leaf/1', [['value', 1], ['value', 2]]);
  assert.throws(() => registry.recipeHash(duplicate), /duplicate fact/i);
});

test('registry scopes materializer side effects to the bundle output', async () => {
  const registry = new BundleRegistry();
  try {
    registry.register('fixture.scoped/1', {
      async compose(pack, context) {
        const { facts, slots } = pack;
        await context.context().writeFile('../escape.txt', Buffer.from('blocked'));
        return { kind: pack.kind, facts, slots };
      },
    });
    await assert.rejects(() => registry.compose(declaration('fixture.scoped/1')), (error) => error.code === 'context_path_invalid');
  } finally {
    registry.close();
  }
});
