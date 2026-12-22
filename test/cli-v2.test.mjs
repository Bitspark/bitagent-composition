import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(root, 'bin', 'bitagent-bundle.mjs');

function extension(directory) {
  const file = path.join(directory, 'extension.mjs');
  writeFileSync(file, `
import { appendFileSync } from 'node:fs';
const leaf = 'consumer.cli.leaf/2';
const group = 'consumer.cli.group/2';
const step = 'consumer.cli.step/2';
const boundStep = 'consumer.cli.bound-step/2';
const stepCapability = Object.freeze({ id: Symbol('consumer.cli.step-capability'), name: 'consumer.cli.step-capability' });
const contract = (kind, ports = {}) => ({ form: 'bitspark.bundle-kind-contract/1', kind, logical: { ports, unknownPorts: 'reject' }, materialized: { ports, unknownPorts: 'reject' } });
export const dataPackExtension = {
  form: 'bitspark.composition.extension/2', name: 'cli-fixture', version: '1.0.0',
  kinds: [{ kind: leaf, version: '1.0.0', digest: 'sha256:${'a'.repeat(64)}' }, { kind: group, version: '1.0.0', digest: 'sha256:${'b'.repeat(64)}' }, { kind: step, version: '1.0.0', digest: 'sha256:${'c'.repeat(64)}' }, { kind: boundStep, version: '1.0.0', digest: 'sha256:${'d'.repeat(64)}' }],
  capabilityBindings: [{ capability: stepCapability, acquire: () => ({ run: (name) => { if (process.env.CLI_STEP_MARKER) appendFileSync(process.env.CLI_STEP_MARKER, String(name)); } }) }],
  register(registry) {
    registry.register(leaf, { createComposeContext: () => undefined, compose: (node) => ({ kind: node.kind, facts: node.facts, slots: {} }), createDecomposeContext: () => undefined, decompose: (node) => ({ kind: node.kind, facts: node.facts, slots: {} }) }, contract(leaf));
    registry.register(group, { createComposeContext: () => undefined, compose: (node) => ({ kind: node.kind, facts: node.facts, slots: node.slots }), createDecomposeContext: () => undefined, decompose: (node) => ({ kind: node.kind, facts: node.facts, slots: node.slots }) }, contract(group, { members: { min: 0, max: 'many', ordering: 'ordered' } }));
    registry.register(step, { createComposeContext: () => undefined, compose: (node) => { const name = node.facts.find(([key]) => key === 'name')?.[1]; if (name === 'reject') throw Object.assign(new Error('step refused'), { code: 'step_refused' }); if (process.env.CLI_STEP_MARKER) appendFileSync(process.env.CLI_STEP_MARKER, String(name)); return { kind: node.kind, facts: node.facts, slots: {} }; }, createDecomposeContext: () => undefined, decompose: (node) => ({ kind: node.kind, facts: node.facts, slots: {} }) }, contract(step));
    registry.register(boundStep, { createComposeContext: (scope) => scope, compose: (node, context) => { const name = node.facts.find(([key]) => key === 'name')?.[1]; context.acquire(stepCapability).run(name); return { kind: node.kind, facts: node.facts, slots: {} }; }, createDecomposeContext: () => undefined, decompose: (node) => ({ kind: node.kind, facts: node.facts, slots: {} }) }, contract(boundStep));
  },
};
`);
  return file;
}

test('v2 CLI loads a consumer extension and composes/decomposes recursive packs', () => {
  const directory = mkdtempSync(path.join(root, 'test', '.cli-v2-'));
  try {
    const extensionFile = extension(directory);
    const declarationFile = path.join(directory, 'declaration.json');
    const declaration = { form: 'bitspark.bundle-declaration/2', kind: 'consumer.cli.group/2', facts: [['name', 'root']], slots: { members: [{ form: 'bitspark.bundle-declaration/2', kind: 'consumer.cli.leaf/2', facts: [['name', 'child']], slots: {} }] } };
    writeFileSync(declarationFile, JSON.stringify(declaration));
    const composed = spawnSync(process.execPath, [cli, 'v2', 'pack', 'compose', '--declaration', declarationFile, '--extension', extensionFile], { cwd: root, encoding: 'utf8' });
    assert.equal(composed.status, 0, composed.stderr);
    const materialized = JSON.parse(composed.stdout);
    assert.equal(materialized.form, 'bitspark.bundle-materialized/2');
    assert.equal(materialized.slots.members[0].kind, 'consumer.cli.leaf/2');
    const materializedFile = path.join(directory, 'materialized.json');
    writeFileSync(materializedFile, JSON.stringify(materialized));
    const decomposed = spawnSync(process.execPath, [cli, 'v2', 'pack', 'decompose', '--declaration', materializedFile, '--extension', extensionFile], { cwd: root, encoding: 'utf8' });
    assert.equal(decomposed.status, 0, decomposed.stderr);
    assert.deepEqual(JSON.parse(decomposed.stdout), declaration);
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('v2 CLI refuses an extension without the versioned descriptor form', () => {
  const directory = mkdtempSync(path.join(root, 'test', '.cli-v2-invalid-'));
  try {
    const extensionFile = path.join(directory, 'extension.mjs');
    const declarationFile = path.join(directory, 'declaration.json');
    writeFileSync(extensionFile, `export default { name: 'invalid', version: '1.0.0', register() {} };`);
    writeFileSync(declarationFile, JSON.stringify({ form: 'bitspark.bundle-declaration/2', kind: 'missing/2', facts: [], slots: {} }));
    const result = spawnSync(process.execPath, [cli, 'v2', 'compose', '--declaration', declarationFile, '--extension', extensionFile], { cwd: root, encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /extension\.form/);
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('v2 CLI preserves a registered kind refusal code', () => {
  const directory = mkdtempSync(path.join(root, 'test', '.cli-v2-refusal-'));
  try {
    const extensionFile = path.join(directory, 'extension.mjs');
    const declarationFile = path.join(directory, 'declaration.json');
    writeFileSync(extensionFile, `
const kind = 'consumer.cli.refusing/2';
const contract = { form: 'bitspark.bundle-kind-contract/1', kind, logical: { ports: {}, unknownPorts: 'reject' }, materialized: { ports: {}, unknownPorts: 'reject' } };
export const dataPackExtension = { form: 'bitspark.composition.extension/2', name: 'refusal-fixture', version: '1.0.0', kinds: [{ kind, version: '1.0.0', digest: 'sha256:${'c'.repeat(64)}' }], register(registry) { registry.register(kind, { createComposeContext: () => undefined, compose: () => { throw Object.assign(new Error('consumer refused'), { code: 'consumer_refused' }); }, createDecomposeContext: () => undefined, decompose: (node) => node }, contract); } };
`);
    writeFileSync(declarationFile, JSON.stringify({ form: 'bitspark.bundle-declaration/2', kind: 'consumer.cli.refusing/2', facts: [], slots: {} }));
    const result = spawnSync(process.execPath, [cli, 'v2', 'pack', 'compose', '--declaration', declarationFile, '--extension', extensionFile], { cwd: root, encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.equal(JSON.parse(result.stdout).code, 'consumer_refused');
    assert.match(result.stderr, /consumer refused/);
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('v2 CLI emits a lock, manifest, and archive for consumer-owned steps', () => {
  const directory = mkdtempSync(path.join(root, 'test', '.cli-v2-archive-'));
  try {
    const extensionFile = extension(directory);
    const declarationFile = path.join(directory, 'declaration.json');
    const lockFile = path.join(directory, 'out', 'lock.json');
    const manifestFile = path.join(directory, 'out', 'manifest.json');
    const archiveFile = path.join(directory, 'out', 'bundle.zip');
    const declaration = { form: 'bitspark.bundle-declaration/2', kind: 'consumer.cli.group/2', facts: [['name', 'root']], slots: { members: [{ form: 'bitspark.bundle-declaration/2', kind: 'consumer.cli.leaf/2', facts: [['name', 'child']], slots: {} }] } };
    writeFileSync(declarationFile, JSON.stringify(declaration));
    const filesFile = path.join(directory, 'files.json');
    writeFileSync(filesFile, JSON.stringify([{ path: 'run.sh', content: '#!/bin/sh\necho cli\n', producer: ['members', 0], origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'def456' }, executable: true }]));
    const composed = spawnSync(process.execPath, [
      cli, 'v2', 'pack', 'compose', '--declaration', declarationFile, '--extension', extensionFile,
      '--files', filesFile, '--lock', lockFile, '--manifest', manifestFile, '--archive', archiveFile,
      '--steps', 'prepare=consumer.cli.leaf/2,verify=consumer.cli.group/2',
    ], { cwd: root, encoding: 'utf8' });
    assert.equal(composed.status, 0, composed.stderr);
    const result = JSON.parse(composed.stdout);
    assert.equal(result.materialized.form, 'bitspark.bundle-materialized/2');
    assert.equal(result.archive.path, archiveFile);
    assert.match(result.archive.digest, /^sha256:[0-9a-f]{64}$/);
    const lock = JSON.parse(readFileSync(lockFile, 'utf8'));
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    assert.equal(lock.form, 'bitspark.bundle-lock/2');
    assert.equal(manifest.form, 'bitspark.bundle-manifest/2');
    assert.equal(manifest.files[0].path, 'run.sh');
    assert.equal(manifest.files[0].kind, 'consumer.cli.leaf/2');
    assert.equal(manifest.files[0].executable, true);
    assert.deepEqual(manifest.steps, [
      {
        name: 'prepare',
        kind: 'consumer.cli.leaf/2',
        evidence: { credential: 'unknown', addresses: { status: 'unknown', values: [] } },
      },
      {
        name: 'verify',
        kind: 'consumer.cli.group/2',
        evidence: { credential: 'unknown', addresses: { status: 'unknown', values: [] } },
      },
    ]);
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('v2 CLI executes named registered steps and propagates their refusal', () => {
  const directory = mkdtempSync(path.join(root, 'test', '.cli-v2-steps-'));
  try {
    const extensionFile = extension(directory);
    const declarationFile = path.join(directory, 'declaration.json');
    const markerFile = path.join(directory, 'step-marker.txt');
    const declaration = { form: 'bitspark.bundle-declaration/2', kind: 'consumer.cli.group/2', facts: [['name', 'root']], slots: {} };
    writeFileSync(declarationFile, JSON.stringify(declaration));
    const composed = spawnSync(process.execPath, [cli, 'v2', 'pack', 'compose', '--declaration', declarationFile, '--extension', extensionFile, '--steps', 'check=consumer.cli.step/2'], { cwd: root, encoding: 'utf8', env: { ...process.env, CLI_STEP_MARKER: markerFile } });
    assert.equal(composed.status, 0, composed.stderr);
    assert.equal(readFileSync(markerFile, 'utf8'), 'check');
    writeFileSync(markerFile, '');
    const bound = spawnSync(process.execPath, [cli, 'v2', 'pack', 'compose', '--declaration', declarationFile, '--extension', extensionFile, '--steps', 'bound=consumer.cli.bound-step/2'], { cwd: root, encoding: 'utf8', env: { ...process.env, CLI_STEP_MARKER: markerFile } });
    assert.equal(bound.status, 0, bound.stderr);
    assert.equal(readFileSync(markerFile, 'utf8'), 'bound');
    const refused = spawnSync(process.execPath, [cli, 'v2', 'pack', 'compose', '--declaration', declarationFile, '--extension', extensionFile, '--steps', 'reject=consumer.cli.step/2'], { cwd: root, encoding: 'utf8', env: { ...process.env, CLI_STEP_MARKER: path.join(directory, 'refused-marker.txt') } });
    assert.notEqual(refused.status, 0);
    assert.equal(JSON.parse(refused.stdout).code, 'step_refused');
    assert.match(refused.stderr, /step refused/);
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
