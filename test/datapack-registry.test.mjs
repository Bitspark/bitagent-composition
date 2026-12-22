import assert from 'node:assert/strict';
import test from 'node:test';
import { DataPackRegistry, DataPackRegistryError, capability, getFact, requireStringFact } from '../src/index.mjs';
import * as core from '../src/core.mjs';

const declaration = (kind, facts = [], slots = {}) => ({ kind, facts, slots });
const contract = (kind, ports = {}) => ({
  form: 'bitspark.bundle-kind-contract/1',
  kind,
  logical: { ports, unknownPorts: 'reject' },
  materialized: { ports, unknownPorts: 'reject' },
});

test('core barrel exposes generic traversal without filesystem providers', () => {
  assert.equal(typeof core.DataPackRegistry, 'function');
  assert.equal(Object.hasOwn(core, 'BundleRegistry'), false);
});

test('data fact accessors read tuple facts without introducing runtime handles', () => {
  const pack = declaration('test.datapack.fact/1', [['name', 'sample'], ['count', 2]]);
  assert.equal(getFact(pack, 'name'), 'sample');
  assert.equal(getFact(pack, 'missing'), undefined);
  assert.equal(requireStringFact(pack, 'name'), 'sample');
  assert.throws(() => requireStringFact(pack, 'count'), /Fact count must be a string/);
});

test('DataPackRegistry composes and decomposes recursive packs without filesystem handles', async () => {
  const registry = new DataPackRegistry();
  const leafKind = 'test.datapack.leaf/1';
  const parentKind = 'test.datapack.parent/1';
  const leafCodec = {
    createComposeContext: (scope, meta) => ({ scope, meta }),
    compose: (pack, context, meta) => ({ kind: pack.kind, facts: pack.facts, slots: {} }),
    createDecomposeContext: (scope, meta) => ({ scope, meta }),
    decompose: (pack, context, meta) => ({ kind: pack.kind, facts: pack.facts, slots: {} }),
  };
  registry.register(leafKind, leafCodec, contract(leafKind));
  registry.register(parentKind, {
    createComposeContext: (scope, meta) => ({ scope, meta }),
    compose: (pack) => ({ kind: pack.kind, facts: pack.facts, slots: pack.slots }),
    createDecomposeContext: (scope, meta) => ({ scope, meta }),
    decompose: (pack) => ({ kind: pack.kind, facts: pack.facts, slots: pack.slots }),
  }, contract(parentKind, {
    children: { min: 1, max: 'many', ordering: 'ordered', expectedKinds: [leafKind] },
  }));

  const input = declaration(parentKind, [['name', 'root']], {
    children: [declaration(leafKind, [['name', 'a']]), declaration(leafKind, [['name', 'b']])],
  });
  const materialized = await registry.compose(input);
  assert.deepEqual(materialized.slots.children.map((child) => child.facts), [[['name', 'a']], [['name', 'b']]]);
  assert.equal(Object.hasOwn(materialized, 'path'), false);
  const logical = await registry.decompose(materialized);
  assert.deepEqual(logical, input);
  registry.close();
});

test('DataPackRegistry creates per-node contexts and caches concurrent recipes in one operation', async () => {
  const registry = new DataPackRegistry();
  const leafKind = 'test.datapack.context-leaf/1';
  const parentKind = 'test.datapack.context-parent/1';
  const service = capability('context-service', (scope) => ({ createdAt: scope.path }));
  let composeCount = 0;
  const seen = [];
  const leafCodec = {
    createComposeContext: (scope, meta) => ({ path: scope.path, service: scope.acquire(service) }),
    compose: (pack, context, meta) => {
      composeCount += 1;
      seen.push({ path: context.path, servicePath: context.service.createdAt, metaPath: meta.path });
      return { kind: pack.kind, facts: pack.facts, slots: {} };
    },
    createDecomposeContext: (scope) => ({ path: scope.path }),
    decompose: (pack) => ({ kind: pack.kind, facts: pack.facts, slots: {} }),
  };
  registry.register(leafKind, leafCodec, contract(leafKind));
  registry.register(parentKind, {
    createComposeContext: () => undefined,
    compose: (pack) => ({ kind: pack.kind, facts: pack.facts, slots: pack.slots }),
    createDecomposeContext: () => undefined,
    decompose: (pack) => ({ kind: pack.kind, facts: pack.facts, slots: pack.slots }),
  }, contract(parentKind, { children: { min: 2, max: 'many', ordering: 'ordered' } }));
  const leaf = declaration(leafKind, [['name', 'same']]);
  const input = declaration(parentKind, [], { children: [leaf, leaf] });
  const [left, right] = await registry.withOperation((scope) => Promise.all([scope.compose(input), scope.compose(input)]));
  assert.deepEqual(left, right);
  assert.equal(composeCount, 1);
  assert.deepEqual(seen, [{ path: ['children', 0], servicePath: [], metaPath: ['children', 0] }]);
  registry.close();
});

test('DataPackRegistry cache policy separates operation, session, and environment realizations', async () => {
  const kind = 'test.datapack.cache/1';
  const pack = declaration(kind, [['value', 'same']]);
  const makeCodec = (counts) => ({
    createComposeContext: () => undefined,
    compose: (node) => { counts.push(node.facts[0][1]); return { kind, facts: node.facts, slots: {} }; },
    createDecomposeContext: () => undefined,
    decompose: (node) => ({ kind, facts: node.facts, slots: {} }),
  });
  const operationCounts = [];
  const operationRegistry = new DataPackRegistry();
  operationRegistry.register(kind, makeCodec(operationCounts), contract(kind));
  await operationRegistry.compose(pack);
  await operationRegistry.compose(pack);
  assert.equal(operationCounts.length, 2);
  operationRegistry.close();

  const sessionCounts = [];
  const sessionRegistry = new DataPackRegistry({ cachePolicy: 'session', environmentFingerprint: 'linux-node24' });
  sessionRegistry.register(kind, makeCodec(sessionCounts), contract(kind));
  await sessionRegistry.compose(pack);
  await sessionRegistry.compose(pack);
  await sessionRegistry.compose(pack, { environmentFingerprint: 'linux-node25' });
  assert.equal(sessionCounts.length, 2);
  sessionRegistry.close();
});

test('DataPackRegistry persistent cache stores and restores canonical materializations', async () => {
  const kind = 'test.datapack.persistent-cache/1';
  const pack = declaration(kind, [['value', 'cached']]);
  const values = new Map();
  const store = { get: (key) => values.get(key), set: (key, value) => values.set(key, value) };
  let firstCalls = 0;
  const codec = {
    createComposeContext: () => undefined,
    compose: (node) => { firstCalls += 1; return { kind, facts: node.facts, slots: {} }; },
    createDecomposeContext: () => undefined,
    decompose: (node) => ({ kind, facts: node.facts, slots: {} }),
  };
  const first = new DataPackRegistry({ cachePolicy: 'persistent', cacheStore: store, codecVersion: '1' });
  first.register(kind, codec, contract(kind));
  await first.compose(pack);
  first.close();
  const second = new DataPackRegistry({ cachePolicy: 'persistent', cacheStore: store, codecVersion: '1' });
  second.register(kind, { ...codec, compose: (node) => { firstCalls += 100; return { kind, facts: node.facts, slots: {} }; } }, contract(kind));
  const result = await second.compose(pack);
  assert.deepEqual(result, { kind, facts: [['value', 'cached']], slots: {} });
  assert.equal(firstCalls, 1);
  second.close();
});

test('DataPackRegistry ignores a persistent record whose materialization hash does not match', async () => {
  const kind = 'test.datapack.persistent-cache-integrity/1';
  const pack = declaration(kind, [['value', 'cached']]);
  const values = new Map();
  const store = { get: (key) => values.get(key), set: (key, value) => values.set(key, value) };
  let calls = 0;
  const codec = {
    createComposeContext: () => undefined,
    compose: (node) => { calls += 1; return { kind, facts: node.facts, slots: {} }; },
    createDecomposeContext: () => undefined,
    decompose: (node) => ({ kind, facts: node.facts, slots: {} }),
  };
  const first = new DataPackRegistry({ cachePolicy: 'persistent', cacheStore: store });
  first.register(kind, codec, contract(kind));
  await first.compose(pack);
  first.close();
  const key = [...values.keys()][0];
  const cached = values.get(key);
  values.set(key, { ...cached, value: { kind, facts: [['value', 'wrong']], slots: {} } });
  const second = new DataPackRegistry({ cachePolicy: 'persistent', cacheStore: store });
  second.register(kind, codec, contract(kind));
  assert.deepEqual(await second.compose(pack), { kind, facts: [['value', 'cached']], slots: {} });
  assert.equal(calls, 2);
  second.close();
});

test('DataPackRegistry rejects ancestor cycles but accepts shared siblings in both phases', { timeout: 3000 }, async () => {
  const registry = new DataPackRegistry();
  const kind = 'test.datapack.recursive/1';
  let calls = 0;
  const identity = (node) => { calls += 1; return node; };
  registry.register(kind, {
    createComposeContext: () => undefined,
    compose: identity,
    createDecomposeContext: () => undefined,
    decompose: identity,
  }, contract(kind, { children: { min: 0, max: 'many', ordering: 'ordered' } }));
  const root = declaration(kind);
  root.slots.children = [declaration(kind, [], { children: [root] })];
  const leaf = declaration(kind, [], { children: [] });
  const shared = declaration(kind, [], { children: [leaf, leaf] });
  await registry.withOperation(async (operation) => {
    for (const phase of ['compose', 'decompose']) {
      calls = 0;
      await assert.rejects(operation[phase](root), { code: 'bundle_cycle' });
      assert.equal(calls, 0);
      assert.deepEqual(await operation[phase](shared), shared);
      assert.equal(calls, 2);
    }
  });
  registry.close();
});

test('DataPackRegistry uses provider-neutral capability bindings per operation', async () => {
  const token = capability('bound-service');
  const seen = [];
  const registry = new DataPackRegistry({ capabilityBindings: [{ capability: token, acquire: (scope) => ({ path: scope.path, source: 'default' }) }] });
  const kind = 'test.datapack.bound-capability/1';
  registry.register(kind, {
    createComposeContext: (scope) => ({ service: scope.acquire(token) }),
    compose: (node, context) => { seen.push(context.service); return node; },
    createDecomposeContext: () => undefined,
    decompose: (node) => node,
  }, contract(kind));
  await registry.compose(declaration(kind));
  await registry.compose(declaration(kind), { capabilityBindings: [{ capability: token, acquire: () => ({ source: 'override' }) }] });
  assert.deepEqual(seen, [{ path: [], source: 'default' }, { source: 'override' }]);
  registry.close();
});

test('DataPackRegistry does not share session cache entries across un-fingerprinted capability bindings', async () => {
  const token = capability('session-bound-service');
  const kind = 'test.datapack.bound-cache/1';
  const seen = [];
  const registry = new DataPackRegistry({ cachePolicy: 'session' });
  registry.register(kind, {
    createComposeContext: (scope) => ({ service: scope.acquire(token) }),
    compose: (node, context) => { seen.push(context.service.source); return { kind, facts: [['source', context.service.source]], slots: {} }; },
    createDecomposeContext: () => undefined,
    decompose: (node) => node,
  }, contract(kind));
  await registry.compose(declaration(kind), { capabilityBindings: [{ capability: token, acquire: () => ({ source: 'A' }) }] });
  await registry.compose(declaration(kind), { capabilityBindings: [{ capability: token, acquire: () => ({ source: 'B' }) }] });
  assert.deepEqual(seen, ['A', 'B']);
  registry.close();
});

test('DataPackRegistry rejects an unknown child kind during decompose', async () => {
  const registry = new DataPackRegistry();
  const parentKind = 'test.datapack.unknown-parent/1';
  registry.register(parentKind, {
    createComposeContext: () => undefined,
    compose: (pack) => ({ kind: pack.kind, facts: pack.facts, slots: pack.slots }),
    createDecomposeContext: () => undefined,
    decompose: (pack) => ({ kind: pack.kind, facts: pack.facts, slots: pack.slots }),
  }, contract(parentKind, { children: { min: 1, max: 'many', ordering: 'ordered' } }));
  await assert.rejects(
    registry.decompose(declaration(parentKind, [], { children: [declaration('test.datapack.missing/1')] })),
    (error) => error instanceof DataPackRegistryError && error.code === 'kind_unknown',
  );
  registry.close();
});

test('DataPackRegistry rejects a compose codec that changes kind', async () => {
  const registry = new DataPackRegistry();
  const kind = 'test.datapack.kind-change/1';
  registry.register(kind, {
    createComposeContext: () => undefined,
    compose: (pack) => ({ kind: 'test.datapack.other/1', facts: pack.facts, slots: {} }),
    createDecomposeContext: () => undefined,
    decompose: (pack) => ({ kind: pack.kind, facts: pack.facts, slots: {} }),
  }, contract(kind));
  await assert.rejects(
    registry.compose(declaration(kind)),
    (error) => error instanceof DataPackRegistryError && error.code === 'materialization_invalid',
  );
  registry.close();
});

test('DataPackRegistry propagates cancellation through node metadata and scope cleanup', async () => {
  const controller = new AbortController();
  const registry = new DataPackRegistry();
  const kind = 'test.datapack.cancel/1';
  let cleaned = false;
  registry.register(kind, {
    createComposeContext: (scope) => {
      scope.defer(() => { cleaned = true; });
      return scope;
    },
    async compose(pack, context, meta) {
      assert.equal(meta.signal, context.signal);
      await new Promise((resolve) => setTimeout(resolve, 30));
      return { kind: pack.kind, facts: pack.facts, slots: {} };
    },
    createDecomposeContext: (scope) => scope,
    decompose: (pack) => ({ kind: pack.kind, facts: pack.facts, slots: {} }),
  }, contract(kind));
  const pending = registry.compose(declaration(kind), { signal: controller.signal });
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(pending, (error) => error instanceof DataPackRegistryError && error.code === 'operation_cancelled');
  assert.equal(cleaned, true);
  registry.close();
});
