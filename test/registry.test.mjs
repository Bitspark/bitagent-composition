import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { BundleRegistry, digestBundleDeclaration, materializeBundleDeclaration } from '../src/index.mjs';

const declaration = (kind, facts = [], slots = {}) => ({ form: 'bitspark.bundle-declaration/v1', kind, facts, slots });

test('recursive registry resolves named slots and returns a bundle directory', async () => {
  const registry = new BundleRegistry();
  try {
    const calls = [];
    registry.register('fixture.leaf/1', {
      materialize: async (facts, slots, context) => {
        calls.push(['leaf', facts, slots]);
        await context.output.writeFile('bundle.txt', Buffer.from(facts.find((fact) => fact.name === 'value').value));
        return { facts };
      },
    });
    registry.register('fixture.parent/1', {
      materialize: async (facts, slots, context) => {
        calls.push(['parent', facts, slots]);
        assert.deepEqual(Object.keys(slots), ['leaf']);
        await context.output.writeFile('bundle.txt', Buffer.from(facts.find((fact) => fact.name === 'value').value));
        await context.output.copy(slots.leaf, 'child');
        await context.output.newContext('nested').writeFile('marker.txt', Buffer.from('scoped'));
        await context.output.writeFile('child-path.txt', Buffer.from(slots.leaf.path));
        return { facts: [{ name: 'produced', value: 'parent' }] };
      },
    });
    const rootDeclaration = declaration('fixture.parent/1', [{ name: 'value', value: 'parent' }], { leaf: declaration('fixture.leaf/1', [{ name: 'value', value: 'leaf' }]) });
    const output = await materializeBundleDeclaration({ declaration: rootDeclaration, registry });
    assert.equal(readFileSync(path.join(output.path, 'bundle.txt'), 'utf8'), 'parent');
    const childPath = readFileSync(path.join(output.path, 'child-path.txt'), 'utf8');
    assert.equal(readFileSync(path.join(childPath, 'bundle.txt'), 'utf8'), 'leaf');
    assert.equal(readFileSync(path.join(output.path, 'child', 'bundle.txt'), 'utf8'), 'leaf');
    assert.equal(readFileSync(path.join(output.path, 'nested', 'marker.txt'), 'utf8'), 'scoped');
    assert.equal(path.dirname(childPath), path.join(registry.sessionDirectory, 'recipes'));
    assert.deepEqual(output.facts, [{ name: 'produced', value: 'parent' }]);
    assert.deepEqual(calls.map(([kind]) => kind), ['leaf', 'parent']);
  } finally {
    registry.close();
  }
});

test('recipe addresses include facts and named slot recipes independent of object order', () => {
  const leaf = declaration('fixture.leaf/1', [{ name: 'z', value: 1 }, { name: 'a', value: 2 }]);
  const first = declaration('fixture.parent/1', [{ name: 'z', value: 1 }, { name: 'a', value: 2 }], { child: leaf });
  const second = declaration('fixture.parent/1', [{ name: 'a', value: 2 }, { name: 'z', value: 1 }], { child: declaration('fixture.leaf/1', [{ name: 'a', value: 2 }, { name: 'z', value: 1 }]) });
  assert.equal(digestBundleDeclaration(first), digestBundleDeclaration(second));
  const changedSlot = structuredClone(second);
  changedSlot.slots.child.facts.find((fact) => fact.name === 'a').value = 3;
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
      async materialize(facts, slots, context) {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        await context.output.writeFile('bundle.txt', Buffer.from('leaf'));
        return { facts: [{ name: 'value', value: 'same' }] };
      },
    });
    const leafDeclaration = declaration('fixture.leaf/1', [{ name: 'value', value: 'same' }]);
    const [first, second] = await Promise.all([registry.bundle(leafDeclaration), registry.bundle(structuredClone(leafDeclaration))]);
    assert.equal(first, second);
    assert.equal(calls, 1);

    const cycle = declaration('fixture.leaf/1', [{ name: 'value', value: 'cycle' }]);
    cycle.slots.self = cycle;
    await assert.rejects(() => registry.bundle(cycle), (error) => error.code === 'bundle_cycle');
  } finally {
    registry.close();
  }
});

test('registry supports arbitrarily deep recursive declarations', async () => {
  const registry = new BundleRegistry();
  try {
    registry.register('fixture.deep/1', {
      materialize: async (facts, slots, context) => {
        const depth = facts.find((fact) => fact.name === 'depth')?.value ?? 'leaf';
        await context.output.writeFile('bundle.txt', Buffer.from(String(depth)));
        if (slots.child !== undefined) await context.output.writeFile('child-path.txt', Buffer.from(slots.child.path));
        return { facts };
      },
    });
    let nested = declaration('fixture.deep/1', [{ name: 'depth', value: 0 }]);
    for (let depth = 1; depth <= 32; depth += 1) nested = declaration('fixture.deep/1', [{ name: 'depth', value: depth }], { child: nested });
    const output = await registry.bundle(nested);
    let current = output.path;
    for (let depth = 32; depth >= 1; depth -= 1) {
      current = readFileSync(path.join(current, 'child-path.txt'), 'utf8');
      assert.equal(readFileSync(path.join(current, 'bundle.txt'), 'utf8'), String(depth - 1));
    }
  } finally {
    registry.close();
  }
});

test('bundle declarations reject duplicate fact names', () => {
  const registry = new BundleRegistry();
  registry.register('fixture.leaf/1', { materialize: () => { throw new Error('unreachable'); } });
  const duplicate = declaration('fixture.leaf/1', [{ name: 'value', value: 1 }, { name: 'value', value: 2 }]);
  assert.throws(() => registry.recipeHash(duplicate), /duplicate fact/i);
});

test('registry scopes materializer side effects to the bundle output', async () => {
  const registry = new BundleRegistry();
  try {
    registry.register('fixture.scoped/1', {
      async materialize(facts, slots, context) {
        await context.output.writeFile('../escape.txt', Buffer.from('blocked'));
        return { facts };
      },
    });
    await assert.rejects(() => registry.bundle(declaration('fixture.scoped/1')), (error) => error.code === 'context_path_invalid');
  } finally {
    registry.close();
  }
});
