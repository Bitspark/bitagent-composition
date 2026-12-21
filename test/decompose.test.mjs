import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  BundleRegistry,
  bundleAssemblyKind,
  createBundleInput,
  decomposeBundleAssembly,
  registerBundleAssembly,
} from '../src/index.mjs';

const declaration = (kind, facts = [], slots = {}) => ({ kind, facts, slots });

test('assembly decomposition exposes child bundle inputs and preserves facts', async () => {
  const registry = new BundleRegistry();
  try {
    registry.register('fixture.file/1', {
      async compose({ kind, facts, slots }, context) {
        const content = facts.find(([name]) => name === 'content')?.[1] ?? '';
        await context.context().writeFile('value.txt', Buffer.from(content));
        return { kind, facts, slots };
      },
    });
    registerBundleAssembly(registry);
    const bundle = await registry.compose(declaration(bundleAssemblyKind, [], {
      first: [declaration('fixture.file/1', [['content', 'one']])],
      second: [declaration('fixture.file/1', [['content', 'two']])],
    }));
    const input = createBundleInput(bundle);
    const decomposition = await decomposeBundleAssembly(input);
    assert.deepEqual(Object.keys(decomposition.slots), ['first', 'second']);
    assert.deepEqual(decomposition.slots.first[0].bundle.facts, [['content', 'one']]);
    assert.equal(Buffer.from(await decomposition.slots.second[0].readFile('value.txt')).toString(), 'two');
    assert.deepEqual(await input.list(), [
      { path: 'bundle-manifest.json', type: 'file', executable: false },
      { path: 'first', type: 'directory', executable: false },
      { path: 'second', type: 'directory', executable: false },
    ]);
  } finally {
    registry.close();
  }
});

test('assembly decomposition honors the declared manifest path', async () => {
  const registry = new BundleRegistry();
  try {
    registry.register('fixture.file/1', {
      async compose({ kind, facts, slots }, context) {
        await context.context().writeFile('value.txt', Buffer.from('custom'));
        return { kind, facts, slots };
      },
    });
    registerBundleAssembly(registry);
    const bundle = await registry.compose(declaration(bundleAssemblyKind, [['manifestPath', 'meta/manifest.json']], {
      child: [declaration('fixture.file/1', [['content', 'custom']])],
    }));
    const decomposition = await decomposeBundleAssembly(createBundleInput(bundle));
    assert.equal(Buffer.from(await decomposition.slots.child[0].readFile('value.txt')).toString(), 'custom');
  } finally {
    registry.close();
  }
});

test('assembly decomposition refuses unsafe or overlapping manifest slots', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-decompose-'));
  try {
    mkdirSync(path.join(directory, 'safe'), { recursive: true });
    mkdirSync(path.join(directory, 'safe', 'nested'), { recursive: true });
    writeFileSync(path.join(directory, 'safe', 'value.txt'), 'safe');
    writeFileSync(path.join(directory, 'bundle-manifest.json'), JSON.stringify({
      form: 'bitspark.bundle-assembly-manifest/v2',
      slots: { escape: [{ path: '../safe' }] },
    }));
    await assert.rejects(() => decomposeBundleAssembly(createBundleInput({ path: directory, facts: [] })), /relative|dot segments|escapes/i);
    writeFileSync(path.join(directory, 'bundle-manifest.json'), JSON.stringify({
      form: 'bitspark.bundle-assembly-manifest/v2',
      slots: { first: [{ path: 'safe' }], nested: [{ path: 'safe/nested' }] },
    }));
    await assert.rejects(() => decomposeBundleAssembly(createBundleInput({ path: directory, facts: [] })), /overlap/i);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
