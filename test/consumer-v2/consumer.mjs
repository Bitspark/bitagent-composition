import { DataPackRegistry, DataPackError } from '@bitspark/bitagent-composition';

export const leafKind = 'consumer.fixture.leaf/2';
export const groupKind = 'consumer.fixture.group/2';
export const failingKind = 'consumer.fixture.failing/2';

const contract = (kind, ports = {}) => ({
  form: 'bitspark.bundle-kind-contract/1',
  kind,
  logical: { ports, unknownPorts: 'reject' },
  materialized: { ports, unknownPorts: 'reject' },
});

export function declaration(kind, facts = [], slots = {}) {
  return { kind, facts, slots };
}

export function createConsumerRegistry({ cleanup = () => {} } = {}) {
  const registry = new DataPackRegistry();
  registry.register(leafKind, {
    createComposeContext: () => undefined,
    compose: (node) => ({ kind: node.kind, facts: node.facts, slots: {} }),
    createDecomposeContext: () => undefined,
    decompose: (node) => ({ kind: node.kind, facts: node.facts, slots: {} }),
  }, contract(leafKind));
  registry.register(groupKind, {
    createComposeContext: (scope) => {
      scope.defer(async () => cleanup());
      return undefined;
    },
    compose: (node) => ({ kind: node.kind, facts: node.facts, slots: node.slots }),
    createDecomposeContext: () => undefined,
    decompose: (node) => ({ kind: node.kind, facts: node.facts, slots: node.slots }),
  }, contract(groupKind, {
    members: { min: 1, max: 'many', ordering: 'ordered', expectedKinds: [leafKind, groupKind] },
  }));
  registry.register(failingKind, {
    createComposeContext: (scope) => {
      scope.defer(async () => cleanup());
      return undefined;
    },
    compose: () => { throw new Error('consumer refusal'); },
    createDecomposeContext: () => undefined,
    decompose: (node) => node,
  }, contract(failingKind));
  return registry;
}

export function isNamedRegistryError(error, code) {
  return error instanceof DataPackError && error.code === code;
}