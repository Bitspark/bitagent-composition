import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  BundleRegistry,
  composeBundleDeclaration,
  decomposeBundleArchive,
  extractBundleArchive,
  parseZip,
} from '../src/index.mjs';

const declaration = (kind, facts = [], slots = {}) => ({ kind, facts, slots });

function capabilityFactory(kind, seen) {
  return (scope) => {
    const { output } = scope;
    // The factory receives scoped capabilities, never the host output path.
    assert.equal(scope.path, undefined);
    const capability = {
      kind,
      scope: output,
      async writeFile(relativePath, bytes) {
        seen.push({ event: 'write', kind, relativePath });
        return output.writeFile(relativePath, bytes);
      },
      async copy(bundle, relativePath = '.') {
        seen.push({ event: 'copy', kind, relativePath });
        return output.copy(bundle, relativePath);
      },
    };
    seen.push({ event: 'context', kind, scope: output });
    return Object.freeze(capability);
  };
}

function readCapabilityFactory(kind, seen) {
  return (scope) => {
    const { input } = scope;
    assert.ok(input);
    assert.equal(scope.path, undefined);
    const capability = {
      kind,
      scope: input,
      async readFile(relativePath) {
        seen.push({ event: 'read', kind, relativePath });
        return input.readFile(relativePath);
      },
      async list(relativePath) {
        seen.push({ event: 'list', kind, relativePath });
        return input.list(relativePath);
      },
    };
    seen.push({ event: 'decompose-context', kind, scope: input });
    return Object.freeze(capability);
  };
}

function registerContextGraph(registry, seen) {
  registry.register('e2e.context-leaf/1', {
    async compose(pack, context) {
      const { facts, slots } = pack;
      assert.deepEqual(Object.keys(slots), []);
      const capability = context.context();
      assert.equal(capability.kind, 'leaf');
      await capability.writeFile('leaf.txt', Buffer.from('leaf\n'));

      // A child scope keeps the leaf capability type while isolating output.
      const nested = context.newContext('nested');
      const nestedCapability = nested.context();
      assert.equal(nestedCapability.kind, 'leaf');
      assert.notEqual(nestedCapability.scope, capability.scope);
      await nestedCapability.writeFile('marker.txt', Buffer.from('nested leaf\n'));
      return { kind: pack.kind, facts: [['kind', 'leaf']], slots };
    },
    decompose(pack) { return { kind: pack.kind, facts: pack.facts, slots: pack.slots }; },
  }, capabilityFactory('leaf', seen));

  registry.register('e2e.context-counter/1', {
    async compose(pack, context) {
      const { facts, slots } = pack;
      assert.deepEqual(Object.keys(slots), []);
      const capability = context.context();
      assert.equal(capability.kind, 'counter');
      await capability.writeFile('counter.txt', Buffer.from('counter\n'));
      return { kind: pack.kind, facts: [['kind', 'counter']], slots };
    },
    decompose(pack) { return { kind: pack.kind, facts: pack.facts, slots: pack.slots }; },
  }, capabilityFactory('counter', seen));

  registry.register('e2e.context-parent/1', {
    async compose(pack, context) {
      const { facts, slots } = pack;
      assert.deepEqual(Object.keys(slots), ['counter', 'leaf']);
      const capability = context.context();
      assert.equal(capability.kind, 'parent');
      await capability.writeFile('parent.txt', Buffer.from('parent\n'));
      await capability.copy(slots.leaf[0], 'leaf');
      await capability.copy(slots.counter[0], 'counter');

      // The parent receives a different capability from each child kind.
      const nested = context.newContext('isolated');
      const nestedCapability = nested.context();
      assert.equal(nestedCapability.kind, 'parent');
      assert.notEqual(nestedCapability.scope, capability.scope);
      await nestedCapability.writeFile('marker.txt', Buffer.from('parent nested\n'));
      return { kind: pack.kind, facts: [['kind', 'parent']], slots };
    },
    async decompose(pack, context) {
      const capability = context.context();
      assert.equal(capability.kind, 'parent-read');
      assert.equal(Buffer.from(await capability.readFile('parent.txt')).toString(), 'parent\n');
      const nested = context.newContext('leaf');
      const nestedCapability = nested.context();
      assert.equal(nestedCapability.kind, 'parent-read');
      assert.notEqual(nestedCapability.scope, capability.scope);
      assert.equal(Buffer.from(await nestedCapability.readFile('leaf.txt')).toString(), 'leaf\n');
      return { kind: pack.kind, facts: [['decomposed', true]], slots: {} };
    },
  }, {
    compose: capabilityFactory('parent', seen),
    decompose: readCapabilityFactory('parent-read', seen),
  });
}

function graphDeclaration() {
  return declaration('e2e.context-parent/1', [], {
    leaf: [declaration('e2e.context-leaf/1')],
    counter: [declaration('e2e.context-counter/1')],
  });
}

test('per-kind contexts remain distinct across a heterogeneous recursive graph', async () => {
  const registry = new BundleRegistry();
  const seen = [];
  registerContextGraph(registry, seen);
  try {
    const result = await registry.compose(graphDeclaration());

    assert.equal(readFileSync(path.join(result.path, 'parent.txt'), 'utf8'), 'parent\n');
    assert.equal(readFileSync(path.join(result.path, 'leaf', 'leaf.txt'), 'utf8'), 'leaf\n');
    assert.equal(readFileSync(path.join(result.path, 'leaf', 'nested', 'marker.txt'), 'utf8'), 'nested leaf\n');
    assert.equal(readFileSync(path.join(result.path, 'counter', 'counter.txt'), 'utf8'), 'counter\n');
    assert.equal(readFileSync(path.join(result.path, 'isolated', 'marker.txt'), 'utf8'), 'parent nested\n');
    assert.ok(!existsSync(path.join(result.path, 'isolated', 'parent.txt')));

    const contextKinds = seen.filter((entry) => entry.event === 'context').map((entry) => entry.kind);
    assert.deepEqual(contextKinds.sort(), ['counter', 'leaf', 'leaf', 'parent', 'parent'].sort());
    assert.notEqual(seen.find((entry) => entry.kind === 'leaf').scope, seen.find((entry) => entry.kind === 'parent').scope);
  } finally {
    registry.close();
  }
});

test('per-kind graph composes, decomposes, and extracts as a deterministic archive', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-perkind-archive-'));
  const registry = new BundleRegistry();
  const seen = [];
  registerContextGraph(registry, seen);
  try {
    const composed = await composeBundleDeclaration({
      declaration: graphDeclaration(),
      registry,
      outDirectory: path.join(directory, 'composed'),
    });
    const archiveEntries = parseZip(readFileSync(composed.archivePath)).map((entry) => entry.name);
    assert.ok(archiveEntries.includes('bundle/parent.txt'));
    assert.ok(archiveEntries.includes('bundle/leaf/leaf.txt'));
    assert.ok(archiveEntries.includes('bundle/leaf/nested/marker.txt'));
    assert.ok(archiveEntries.includes('bundle/counter/counter.txt'));

    const extracted = extractBundleArchive({
      archivePath: composed.archivePath,
      into: path.join(directory, 'extracted'),
      expectedBundleDigest: composed.bundleDigest,
      expectedRecipeHash: composed.recipeHash,
    });
    assert.equal(readFileSync(path.join(extracted.into, 'leaf', 'leaf.txt'), 'utf8'), 'leaf\n');
    assert.equal(readFileSync(path.join(extracted.into, 'counter', 'counter.txt'), 'utf8'), 'counter\n');

    assert.throws(
      () => extractBundleArchive({
        archivePath: composed.archivePath,
        into: path.join(directory, 'wrong-recipe'),
        expectedRecipeHash: `sha256:${'0'.repeat(64)}`,
      }),
      (error) => error?.code === 'recipe_hash_mismatch',
    );

    const decomposed = await decomposeBundleArchive({
      archivePath: composed.archivePath,
      into: path.join(directory, 'decomposed'),
      registry,
      verifyAgainstRegistry: true,
      expectedBundleDigest: composed.bundleDigest,
      expectedRecipeHash: composed.recipeHash,
    });
    assert.equal(decomposed.bundle, composed.bundle);
    assert.equal(readFileSync(path.join(decomposed.into, 'isolated', 'marker.txt'), 'utf8'), 'parent nested\n');

    const graphDecomposition = await registry.decompose(composed.bundle);
    assert.deepEqual(graphDecomposition, { kind: 'e2e.context-parent/1', facts: [['decomposed', true]], slots: {} });
    assert.equal(seen.filter((entry) => entry.event === 'decompose-context').length, 2);
  } finally {
    registry.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('per-kind context and archive failures retain explicit error boundaries', async () => {
  const registry = new BundleRegistry();
  try {
    let lazyFactoryCalls = 0;
    registry.register('e2e.context-lazy/1', {
      async compose(pack) {
        return { kind: pack.kind, facts: pack.facts, slots: pack.slots };
      },
    }, () => {
      lazyFactoryCalls += 1;
      throw new Error('lazy capability must not be constructed');
    });
    const lazy = await registry.compose(declaration('e2e.context-lazy/1', [['value', 'lazy']]));
    assert.deepEqual(lazy.facts, [['value', 'lazy']]);
    assert.equal(lazyFactoryCalls, 0);
    await assert.rejects(
      () => registry.decompose({ kind: 'e2e.context-lazy/1', path: os.tmpdir(), facts: [], slots: {} }),
      (error) => error?.code === 'bundle_invalid',
    );

    registry.register('e2e.context-unsafe/1', {
      async compose(pack, context) {
        const { facts } = pack;
        const capability = context.context();
        await capability.writeFile('../escape.txt', Buffer.from('blocked'));
        return { kind: pack.kind, facts, slots };
      },
    }, capabilityFactory('unsafe', []));
    await assert.rejects(
      () => registry.compose(declaration('e2e.context-unsafe/1')),
      (error) => error?.code === 'context_path_invalid',
    );

    registry.register('e2e.context-factory-failure/1', {
      async compose(pack, context) {
        const { facts } = pack;
        context.context();
        return { kind: pack.kind, facts, slots };
      },
    }, () => { throw new Error('capability unavailable'); });
    await assert.rejects(
      () => registry.compose(declaration('e2e.context-factory-failure/1')),
      (error) => error?.code === 'materialization_failed',
    );
  } finally {
    registry.close();
  }
});
