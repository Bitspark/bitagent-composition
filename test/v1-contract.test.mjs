import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  BundleRegistry,
  canonicalizeBundleDeclaration,
  composeBundleDeclaration,
  digestBundleDeclaration,
  extractBundleArchive,
} from '../src/index.mjs';

const declaration = (kind, facts = [], slots = {}) => ({ kind, facts, slots });

function schemaFor(kind) {
  if (kind === 'v1.root/1') {
    return {
      ports: {
        plugins: {
          min: 0,
          max: 'many',
          ordering: 'set',
          identity: { kind: 'fact', name: 'id' },
        },
        steps: { min: 0, max: 'many', ordering: 'ordered' },
      },
      unknownPorts: 'reject',
    };
  }
  return { ports: {}, unknownPorts: 'reject' };
}

test('v1 canonicalization normalizes facts, slot names, and omitted optional ports', () => {
  const child = declaration('v1.child/1', [['value', 'child']]);
  const input = declaration('v1.root/1', [['z', 1], ['a', 2]], {
    steps: [child],
  });
  const normalized = canonicalizeBundleDeclaration(input, schemaFor);

  assert.deepEqual(normalized, {
    kind: 'v1.root/1',
    facts: [['a', 2], ['z', 1]],
    slots: {
      plugins: [],
      steps: [{ kind: 'v1.child/1', facts: [['value', 'child']], slots: {} }],
    },
  });
});

test('v1 identity normalization uses Unicode NFC before ordering and hashing', () => {
  const decomposed = 'e\u0301';
  const composed = '\u00e9';
  const contract = {
    form: 'bitspark.bundle-kind-contract/1',
    kind: 'v1.unicode/1',
    logical: { ports: { items: { min: 0, max: 'many', ordering: 'set', identity: { kind: 'fact', name: 'id', normalize: 'string' } } }, unknownPorts: 'reject' },
    materialized: { ports: {}, unknownPorts: 'reject' },
  };
  const left = canonicalizeBundleDeclaration({ kind: 'v1.unicode/1', facts: [], slots: { items: [{ kind: 'v1.item/1', facts: [['id', decomposed]], slots: {} }] } }, contract);
  const right = canonicalizeBundleDeclaration({ kind: 'v1.unicode/1', facts: [], slots: { items: [{ kind: 'v1.item/1', facts: [['id', composed]], slots: {} }] } }, contract);
  assert.deepEqual(left, right);
});

test('v1 hashing follows per-port order semantics and rejects duplicate set identities', () => {
  const pluginA = declaration('v1.plugin/1', [['id', 'a']]);
  const pluginB = declaration('v1.plugin/1', [['id', 'b']]);
  const first = declaration('v1.root/1', [], {
    plugins: [pluginA, pluginB],
    steps: [pluginA, pluginB],
  });
  const reorderedSet = declaration('v1.root/1', [], {
    steps: [pluginA, pluginB],
    plugins: [pluginB, pluginA],
  });
  const reorderedSequence = declaration('v1.root/1', [], {
    plugins: [pluginA, pluginB],
    steps: [pluginB, pluginA],
  });

  assert.equal(digestBundleDeclaration(first, schemaFor), digestBundleDeclaration(reorderedSet, schemaFor));
  assert.notEqual(digestBundleDeclaration(first, schemaFor), digestBundleDeclaration(reorderedSequence, schemaFor));

  const duplicate = declaration('v1.root/1', [], {
    plugins: [pluginA, declaration('v1.plugin/1', [['id', 'a']])],
  });
  assert.throws(() => canonicalizeBundleDeclaration(duplicate, schemaFor), /duplicate|identity/i);
});

function registerV1Graph(registry, calls) {
  registry.register('v1.leaf/1', {
    async compose(pack, context) {
      calls.push(['compose-leaf', pack]);
      await context.context().writeFile('value.txt', Buffer.from(String(pack.facts.find(([name]) => name === 'value')?.[1] ?? '')));
      return { kind: pack.kind, facts: pack.facts, slots: {} };
    },
    async decompose(pack, context) {
      calls.push(['decompose-leaf', pack]);
      assert.equal(Buffer.from(await context.context().readFile('value.txt')).toString(), String(pack.facts.find(([name]) => name === 'value')?.[1] ?? ''));
      return { kind: pack.kind, facts: pack.facts, slots: {} };
    },
  });
  registry.register('v1.parent/1', {
    async compose(pack, context) {
      calls.push(['compose-parent', pack]);
      assert.deepEqual(Object.keys(pack.slots), ['children']);
      assert.equal(pack.slots.children.length, 2);
      await context.context().writeFile('value.txt', Buffer.from('parent'));
      await context.context().copy(pack.slots.children[0], 'first');
      await context.context().copy(pack.slots.children[1], 'second');
      return { kind: pack.kind, facts: pack.facts, slots: pack.slots };
    },
    async decompose(pack, context) {
      calls.push(['decompose-parent', pack]);
      assert.deepEqual(Object.keys(pack.slots), ['children']);
      assert.equal(pack.slots.children.length, 2);
      assert.equal(Buffer.from(await context.context().readFile('value.txt')).toString(), 'parent');
      return { kind: pack.kind, facts: pack.facts, slots: pack.slots };
    },
  });
}

test('v1 registry traverses map-of-arrays recursively in both directions', async () => {
  const registry = new BundleRegistry();
  const calls = [];
  registerV1Graph(registry, calls);
  const logical = declaration('v1.parent/1', [['value', 'parent']], {
    children: [
      declaration('v1.leaf/1', [['value', 'first']]),
      declaration('v1.leaf/1', [['value', 'second']]),
    ],
  });
  try {
    const materialized = await registry.compose(logical);
    assert.equal(readFileSync(path.join(materialized.path, 'value.txt'), 'utf8'), 'parent');
    assert.equal(readFileSync(path.join(materialized.path, 'first', 'value.txt'), 'utf8'), 'first');
    assert.equal(readFileSync(path.join(materialized.path, 'second', 'value.txt'), 'utf8'), 'second');
    assert.equal(materialized.slots.children.length, 2);

    const decomposed = await registry.decompose(materialized);
    assert.deepEqual(decomposed, logical);
    assert.deepEqual(calls.map(([operation]) => operation), [
      'compose-leaf',
      'compose-leaf',
      'compose-parent',
      'decompose-leaf',
      'decompose-leaf',
      'decompose-parent',
    ]);
  } finally {
    registry.close();
  }
});

test('v1 operation scopes own capability cleanup across nested composition', async () => {
  const registry = new BundleRegistry();
  const outcomes = [];
  let operationSignal;
  registry.register('v1.scoped/1', {
    async compose(pack, context) {
      operationSignal = context.context().signal;
      await context.context().writeFile('value.txt', Buffer.from('scoped'));
      return { kind: pack.kind, facts: pack.facts, slots: {} };
    },
  }, (scope) => {
    assert.ok(scope.signal instanceof AbortSignal);
    scope.defer((outcome) => outcomes.push(outcome));
    return scope.output;
  });
  try {
    await registry.withOperation(async (operation) => {
      assert.equal(operation.signal.aborted, false);
      await operation.compose(declaration('v1.scoped/1'));
      assert.equal(outcomes.length, 0);
    });
    assert.equal(operationSignal.aborted, false);
    assert.deepEqual(outcomes, ['success']);
  } finally {
    registry.close();
  }
});

test('v1 operation scopes run failure cleanup and abort their signal', async () => {
  const registry = new BundleRegistry();
  const outcomes = [];
  let signal;
  registry.register('v1.failure/1', {
    async compose(pack, context) {
      signal = context.context().signal;
      throw new Error('compose failed');
    },
  }, (scope) => {
    signal = scope.signal;
    scope.defer((outcome) => outcomes.push({ outcome, aborted: scope.signal.aborted }));
    return scope.output;
  });
  try {
    await assert.rejects(() => registry.compose(declaration('v1.failure/1')), /compose failed/);
    assert.equal(signal.aborted, true);
    assert.deepEqual(outcomes, [{ outcome: 'failure', aborted: true }]);
  } finally {
    registry.close();
  }
});

test('v1 registry validates kind slot schemas before side effects', async () => {
  const registry = new BundleRegistry();
  let composeCalls = 0;
  registry.register('v1.schema/1', {
    async compose(pack) {
      composeCalls += 1;
      assert.deepEqual(pack.slots.optional, []);
      assert.equal(pack.slots.required.length, 1);
      return { kind: pack.kind, facts: pack.facts, slots: pack.slots };
    },
  }, undefined, {
    ports: {
      required: { min: 1, max: 1, ordering: 'ordered' },
      optional: { min: 0, max: 'many', ordering: 'ordered' },
    },
    unknownPorts: 'reject',
  });
  registry.register('v1.schema-child/1', {
    async compose(pack) {
      return { kind: pack.kind, facts: pack.facts, slots: {} };
    },
  });
  try {
    await assert.rejects(
      () => registry.compose(declaration('v1.schema/1', [], { required: [] })),
      (error) => error?.code === 'schema_invalid',
    );
    await assert.rejects(
      () => registry.compose(declaration('v1.schema/1', [], { required: [declaration('v1.schema-child/1')], extra: [] })),
      (error) => error?.code === 'unknown_field',
    );
    assert.equal(composeCalls, 0);

    await registry.compose(declaration('v1.schema/1', [], {
      required: [declaration('v1.schema-child/1')],
    }));
    assert.equal(composeCalls, 1);
  } finally {
    registry.close();
  }
});

test('v1 recursive bundles survive archive round-trip with ordered child lists', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bitagent-v1-archive-'));
  const registry = new BundleRegistry();
  registerV1Graph(registry, []);
  const logical = declaration('v1.parent/1', [['value', 'parent']], {
    children: [
      declaration('v1.leaf/1', [['value', 'child']]),
      declaration('v1.leaf/1', [['value', 'child-2']]),
    ],
  });
  try {
    const composed = await composeBundleDeclaration({
      declaration: logical,
      registry,
      outDirectory: path.join(root, 'composed'),
    });
    const extracted = extractBundleArchive({
      archivePath: composed.archivePath,
      into: path.join(root, 'extracted'),
      expectedBundleDigest: composed.bundleDigest,
      expectedRecipeHash: composed.recipeHash,
    });
    assert.deepEqual(extracted.declaration, logical);
    assert.equal(readFileSync(path.join(extracted.into, 'value.txt'), 'utf8'), 'parent');
    assert.equal(readFileSync(path.join(extracted.into, 'first', 'value.txt'), 'utf8'), 'child');
    assert.equal(readFileSync(path.join(extracted.into, 'second', 'value.txt'), 'utf8'), 'child-2');
  } finally {
    registry.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('v1 generic archives persist the registry-canonical declaration', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bitagent-v1-schema-archive-'));
  const registry = new BundleRegistry();
  registry.register('v1.archive-schema/1', {
    async compose(pack, context) {
      await context.context().writeFile('value.txt', Buffer.from('archive'));
      return { kind: pack.kind, facts: pack.facts, slots: pack.slots };
    },
  }, undefined, {
    ports: { plugins: { min: 0, max: 'many', ordering: 'ordered' } },
    unknownPorts: 'reject',
  });
  const logical = declaration('v1.archive-schema/1', [['value', 'archive']]);
  try {
    const composed = await composeBundleDeclaration({
      declaration: logical,
      registry,
      outDirectory: path.join(root, 'composed'),
    });
    const extracted = extractBundleArchive({
      archivePath: composed.archivePath,
      into: path.join(root, 'extracted'),
      expectedBundleDigest: composed.bundleDigest,
      expectedRecipeHash: composed.recipeHash,
    });
    assert.deepEqual(extracted.declaration.slots, { plugins: [] });
  } finally {
    registry.close();
    rmSync(root, { recursive: true, force: true });
  }
});
