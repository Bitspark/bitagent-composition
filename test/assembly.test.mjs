import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { BundleRegistry, bundleAssemblyKind, bundleAssemblyManifestForm, registerBundleAssembly } from '../src/index.mjs';

const declaration = (kind, facts = [], slots = {}) => ({ kind, facts, slots });

test('assembly materializer copies named child slots and writes a deterministic manifest', async () => {
  const registry = new BundleRegistry();
  try {
    registry.register('fixture.file/1', {
      async compose(pack, context) {
        const { facts, slots } = pack;
        await context.context().writeFile('value.txt', Buffer.from(String(facts.find((fact) => fact[0] === 'value')[1])));
        return { kind: 'fixture.file/1', facts, slots };
      },
    });
    registerBundleAssembly(registry);
    const result = await registry.compose(declaration(bundleAssemblyKind, [['includeFacts', true]], {
      first: [declaration('fixture.file/1', [['value', 'one']])],
      second: [declaration('fixture.file/1', [['value', 'two']])],
    }));
    assert.equal(readFileSync(path.join(result.path, 'first', 'value.txt'), 'utf8'), 'one');
    assert.equal(readFileSync(path.join(result.path, 'second', 'value.txt'), 'utf8'), 'two');
    const manifest = JSON.parse(readFileSync(path.join(result.path, 'bundle-manifest.json'), 'utf8'));
    assert.deepEqual(manifest, {
      form: bundleAssemblyManifestForm,
      slots: {
        first: [{ path: 'first', facts: [['value', 'one']] }],
        second: [{ path: 'second', facts: [['value', 'two']] }],
      },
    });
  } finally {
    registry.close();
  }
});

test('assembly materializer supports a custom manifest path and omits child facts', async () => {
  const registry = new BundleRegistry();
  try {
    registry.register('fixture.empty/1', { async compose({ kind, facts, slots }) { return { kind, facts, slots }; } });
    registerBundleAssembly(registry);
    const result = await registry.compose(declaration(bundleAssemblyKind, [
      ['manifestPath', 'meta/manifest.json'],
      ['includeFacts', false],
    ], { child: [declaration('fixture.empty/1', [['answer', 42]])] }));
    assert.deepEqual(JSON.parse(readFileSync(path.join(result.path, 'meta', 'manifest.json'), 'utf8')), {
      form: bundleAssemblyManifestForm,
      slots: { child: [{ path: 'child' }] },
    });
    assert.deepEqual(result.facts, [
      ['includeFacts', false],
      ['manifestPath', 'meta/manifest.json'],
    ]);
  } finally {
    registry.close();
  }
});

test('assembly materializer rejects unsafe manifest paths through the scoped context', async () => {
  const registry = new BundleRegistry();
  try {
    registerBundleAssembly(registry);
    await assert.rejects(() => registry.compose(declaration(bundleAssemblyKind, [['manifestPath', '../manifest.json']])), /manifestPath must not contain/);
  } finally {
    registry.close();
  }
});

test('assembly materializer rejects malformed option facts instead of defaulting them', async () => {
  const registry = new BundleRegistry();
  try {
    registerBundleAssembly(registry);
    await assert.rejects(() => registry.compose(declaration(bundleAssemblyKind, [['includeFacts', null]])), /includeFacts must be boolean/);
  } finally {
    registry.close();
  }
});
