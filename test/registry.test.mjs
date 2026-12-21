import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BundleRegistry, digestBundleDeclaration, materializeBundleDeclaration } from '../src/index.mjs';

const declaration = (kind, facts = [], slots = {}) => ({ form: 'bitspark.bundle-declaration/v1', kind, facts, slots });

function directory(root, name, content) {
  const output = path.join(root, name);
  mkdirSync(output, { recursive: true });
  writeFileSync(path.join(output, 'bundle.txt'), content);
  return output;
}

test('recursive registry resolves named slots and returns a bundle directory', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bitagent-registry-'));
  const registry = new BundleRegistry();
  try {
    const calls = [];
    registry.register('fixture.leaf/1', {
      materialize: (facts, slots) => {
        calls.push(['leaf', facts, slots]);
        return directory(root, 'leaf', facts.find((fact) => fact.name === 'value').value);
      },
    });
    registry.register('fixture.parent/1', {
      materialize: (facts, slots) => {
        calls.push(['parent', facts, slots]);
        assert.deepEqual(Object.keys(slots), ['leaf']);
        const output = directory(root, 'parent', facts.find((fact) => fact.name === 'value').value);
        writeFileSync(path.join(output, 'child-path.txt'), slots.leaf);
        return output;
      },
    });
    const rootDeclaration = declaration('fixture.parent/1', [{ name: 'value', value: 'parent' }], { leaf: declaration('fixture.leaf/1', [{ name: 'value', value: 'leaf' }]) });
    const output = await materializeBundleDeclaration({ declaration: rootDeclaration, registry });
    assert.equal(readFileSync(path.join(output, 'bundle.txt'), 'utf8'), 'parent');
    const childPath = readFileSync(path.join(output, 'child-path.txt'), 'utf8');
    assert.equal(readFileSync(path.join(childPath, 'bundle.txt'), 'utf8'), 'leaf');
    assert.equal(path.dirname(childPath), path.join(registry.sessionDirectory, 'recipes'));
    assert.deepEqual(calls.map(([kind]) => kind), ['leaf', 'parent']);
  } finally {
    registry.close();
    rmSync(root, { recursive: true, force: true });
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
  const root = mkdtempSync(path.join(os.tmpdir(), 'bitagent-registry-reuse-'));
  const registry = new BundleRegistry();
  try {
    let calls = 0;
    registry.register('fixture.leaf/1', {
      async materialize() {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        return directory(root, `leaf-${calls}`, 'leaf');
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
    rmSync(root, { recursive: true, force: true });
  }
});

test('registry supports arbitrarily deep recursive declarations', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bitagent-registry-deep-'));
  const registry = new BundleRegistry();
  try {
    registry.register('fixture.deep/1', {
      materialize: (facts, slots) => {
        const depth = facts.find((fact) => fact.name === 'depth')?.value ?? 'leaf';
        const output = directory(root, `depth-${depth}`, String(depth));
        if (slots.child !== undefined) writeFileSync(path.join(output, 'child-path.txt'), slots.child);
        return output;
      },
    });
    let nested = declaration('fixture.deep/1', [{ name: 'depth', value: 0 }]);
    for (let depth = 1; depth <= 32; depth += 1) nested = declaration('fixture.deep/1', [{ name: 'depth', value: depth }], { child: nested });
    const output = await registry.bundle(nested);
    let current = output;
    for (let depth = 32; depth >= 1; depth -= 1) {
      current = readFileSync(path.join(current, 'child-path.txt'), 'utf8');
      assert.equal(readFileSync(path.join(current, 'bundle.txt'), 'utf8'), String(depth - 1));
    }
  } finally {
    registry.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('bundle declarations reject duplicate fact names', () => {
  const registry = new BundleRegistry();
  registry.register('fixture.leaf/1', { materialize: () => { throw new Error('unreachable'); } });
  const duplicate = declaration('fixture.leaf/1', [{ name: 'value', value: 1 }, { name: 'value', value: 2 }]);
  assert.throws(() => registry.recipeHash(duplicate), /duplicate fact/i);
});
