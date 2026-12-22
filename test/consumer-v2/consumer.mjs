import { RegisteredDataPackRegistry, DataPackError } from '@bitspark/bitagent-composition';

export const leafKind = 'consumer.fixture.leaf/2';
export const groupKind = 'consumer.fixture.group/2';
export const failingKind = 'consumer.fixture.failing/2';
export const folderKind = 'consumer.fixture.repository-folder/2';
export const runnableKind = 'consumer.fixture.runnable-part/2';
export const handoffKind = 'consumer.fixture.build-handoff/2';
export const reportKind = 'consumer.fixture.test-report/2';
export const workflowKind = 'consumer.fixture.workflow/2';
const digest = (letter) => `sha256:${letter.repeat(64)}`;

const contract = (kind, ports = {}) => ({
  form: 'bitspark.bundle-kind-contract/1',
  kind,
  logical: { ports, unknownPorts: 'reject' },
  materialized: { ports, unknownPorts: 'reject' },
});

export function declaration(kind, facts = [], slots = {}) {
  return { form: 'bitspark.bundle-declaration/2', kind, facts, slots };
}

const registration = (kind, letter) => ({ form: 'bitspark.bundle-kind-registration/2', name: kind, version: '2.0.0', digest: digest(letter), contract: { name: 'bitspark.bundle-kind-contract', version: '1.0.0' }, capabilities: [] });

export function createConsumerRegistry({ cleanup = () => {} } = {}) {
  const registry = new RegisteredDataPackRegistry();
  registry.register(registration(leafKind, 'a'), {
    createComposeContext: () => undefined,
    compose: (node) => ({ kind: node.kind, facts: node.facts, slots: {} }),
    createDecomposeContext: () => undefined,
    decompose: (node) => ({ kind: node.kind, facts: node.facts, slots: {} }),
  }, contract(leafKind));
  registry.register(registration(groupKind, 'b'), {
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
  registry.register(registration(failingKind, 'c'), {
    createComposeContext: (scope) => {
      scope.defer(async () => cleanup());
      return undefined;
    },
    compose: () => { throw Object.assign(new Error('consumer refusal'), { code: 'consumer_refused' }); },
    createDecomposeContext: () => undefined,
    decompose: (node) => node,
  }, contract(failingKind));
  return registry;
}

export function isNamedRegistryError(error, code) {
  return error instanceof DataPackError && error.code === code;
}

const passthroughCodec = Object.freeze({
  createComposeContext: () => undefined,
  compose: (node) => ({ kind: node.kind, facts: node.facts, slots: node.slots }),
  createDecomposeContext: () => undefined,
  decompose: (node) => ({ kind: node.kind, facts: node.facts, slots: node.slots }),
});

function factValue(facts, name) {
  return facts.find(([key]) => key === name)?.[1];
}

export function createWorkflowRegistry() {
  const registry = new RegisteredDataPackRegistry();
  const entries = [[folderKind, 'd'], [runnableKind, 'e'], [handoffKind, 'f'], [reportKind, '1'], [workflowKind, '2']];
  for (const [kind, letter] of entries) {
    const codec = kind === folderKind ? {
      ...passthroughCodec,
      compose: (node) => {
        const status = factValue(node.facts, 'targets');
        if (status === 'missing') throw Object.assign(new Error('targets declaration missing'), { code: 'targets_missing' });
        if (status === 'old') throw Object.assign(new Error('targets declaration is older than the form'), { code: 'targets_old' });
        return { kind: node.kind, facts: node.facts, slots: node.slots };
      },
    } : passthroughCodec;
    const workflowPorts = kind === workflowKind ? {
      repository: { min: 1, max: 1, ordering: 'ordered' },
      runnable: { min: 0, max: 'many', ordering: 'ordered' },
      handoff: { min: 0, max: 'many', ordering: 'ordered' },
      report: { min: 0, max: 'many', ordering: 'ordered' },
    } : {};
    registry.register(registration(kind, letter), codec, contract(kind, workflowPorts));
  }
  return registry;
}

export function workflowDeclaration(targets = 'current') {
  return declaration(workflowKind, [['name', 'workflow']], {
    repository: [declaration(folderKind, [['repository', 'one'], ['targets', targets]])],
    runnable: [declaration(runnableKind, [['repository', 'one'], ['checkout', 'shared']]), declaration(runnableKind, [['repository', 'one'], ['checkout', 'shared']])],
    handoff: [declaration(handoffKind, [['name', 'build-only']])],
    report: [declaration(reportKind, [['passed', 3], ['failed', 1], ['skipped', 0]])],
  });
}
