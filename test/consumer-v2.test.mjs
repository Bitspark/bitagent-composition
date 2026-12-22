import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { composeBundleV2Archive, DataPackError, verifyBundleV2Archive } from '@bitspark/bitagent-composition';
import { createConsumerRegistry, createWorkflowRegistry, declaration, groupKind, isNamedRegistryError, leafKind, failingKind, workflowDeclaration, runnableKind, reportKind } from './consumer-v2/consumer.mjs';

const leaf = (name) => declaration(leafKind, [['name', name]]);
const group = (...members) => declaration(groupKind, [['name', 'consumer-root']], { members });

test('external consumer fixture imports only package exports and composes nested kinds', async () => {
  const registry = createConsumerRegistry();
  const input = group(leaf('a'), group(leaf('b'), leaf('c')));
  const materialized = await registry.compose(input);
  assert.equal(materialized.form, 'bitspark.bundle-materialized/2');
  assert.equal(registry.hash(input, 'logical'), registry.hash({ ...input, slots: { members: [input.slots.members[0], input.slots.members[1]] } }, 'logical'));
  const logical = await registry.decompose(materialized);
  assert.deepEqual(logical, input);
  registry.close();
});

test('external consumer fixture receives deterministic recipe identity independent of object order', async () => {
  const registry = createConsumerRegistry();
  const left = group(leaf('a'), leaf('b'));
  const right = { form: 'bitspark.bundle-declaration/2', slots: { members: [leaf('a'), leaf('b')] }, facts: [['name', 'consumer-root']], kind: groupKind };
  assert.equal(registry.hash(left, 'logical'), registry.hash(right, 'logical'));
  assert.deepEqual(await registry.compose(left), await registry.compose(right));
  registry.close();
});

test('external consumer fixture reports named refusal and cleans up after failure', async () => {
  let cleanups = 0;
  const registry = createConsumerRegistry({ cleanup: () => { cleanups += 1; } });
  await assert.rejects(registry.compose(declaration(failingKind)), (error) => {
    assert.equal(error.code, 'consumer_refused');
    return /consumer refusal/.test(error.message);
  });
  assert.equal(cleanups, 1);
  await assert.rejects(registry.compose(declaration('consumer.fixture.unknown/2')), (error) => isNamedRegistryError(error, 'kind_unknown'));
  registry.close();
});

test('external consumer fixture rejects recursive cycles before codec invocation', async () => {
  const registry = createConsumerRegistry();
  const cyclic = group(leaf('a'));
  cyclic.slots.members.push(cyclic);
  await assert.rejects(registry.compose(cyclic), (error) => error instanceof DataPackError && error.code === 'bundle_cycle');
  registry.close();
});

test('external consumer fixture models source-only folders beside runnable parts and one shared checkout', async () => {
  const registry = createWorkflowRegistry();
  const input = workflowDeclaration();
  const materialized = await registry.compose(input);
  assert.equal(materialized.slots.repository[0].facts.find(([name]) => name === 'targets')[1], 'current');
  assert.equal(materialized.slots.runnable.length, 2);
  assert.equal(materialized.slots.runnable[0].facts.find(([name]) => name === 'checkout')[1], 'shared');
  registry.close();
});

test('external consumer fixture refuses missing and old target declarations by named extension errors', async () => {
  for (const status of ['missing', 'old']) {
    const registry = createWorkflowRegistry();
    await assert.rejects(registry.compose(workflowDeclaration(status)), (error) => error.code === `targets_${status}` && error.message.includes(`targets declaration ${status === 'missing' ? 'missing' : 'is older'}`));
    registry.close();
  }
});

test('external consumer fixture keeps build-only handoffs out of the archive and preserves report counts', async () => {
  const registry = createWorkflowRegistry();
  const directory = mkdtempSync(path.join(os.tmpdir(), 'consumer-v2-archive-'));
  try {
    const result = await composeBundleV2Archive({
      declaration: workflowDeclaration(),
      registry,
      outDirectory: directory,
      files: [
        { path: 'bin/run.mjs', bytes: Buffer.from('console.log("ok")\n'), producer: ['runnable', 0], origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'def456' }, executable: true },
        { path: 'reports/tests.json', bytes: Buffer.from('{"passed":3,"failed":1,"skipped":0}\n'), producer: ['report', 0], origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'ghi789' } },
      ],
    });
    const paths = result.manifest.files.map((file) => file.path);
    assert.deepEqual(paths, ['bin/run.mjs', 'reports/tests.json']);
    assert.equal(result.manifest.files.find((file) => file.path === 'reports/tests.json').kind, 'consumer.fixture.test-report/2');
  } finally {
    registry.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('external consumer fixture can refuse in a pre-archive step and unpack/run in a post-archive step', async () => {
  const registry = createWorkflowRegistry();
  const directory = mkdtempSync(path.join(os.tmpdir(), 'consumer-v2-hooks-'));
  try {
    await assert.rejects(composeBundleV2Archive({
      declaration: workflowDeclaration(), registry, outDirectory: directory,
      files: [{ path: 'secret.txt', bytes: Buffer.from('refuse-me'), producer: ['runnable', 0], origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'def456' } }],
      preArchive: ({ files }) => { if (files.some((file) => file.bytes.toString().includes('refuse-me'))) throw Object.assign(new Error('pattern refused'), { code: 'pattern_refused' }); },
    }), (error) => error.code === 'pattern_refused');
    const output = path.join(directory, 'post');
    const result = await composeBundleV2Archive({
      declaration: workflowDeclaration(), registry, outDirectory: directory,
      files: [{ path: 'bin/run.mjs', bytes: Buffer.from('console.log("post")\n'), producer: ['runnable', 0], origin: { type: 'committed', pick: 'runtime', commit: 'abc123', blob: 'def456' }, executable: true }],
      postArchive: ({ archivePath }) => verifyBundleV2Archive({ archivePath, into: output }),
    });
    const checked = verifyBundleV2Archive({ archivePath: result.archivePath, into: path.join(directory, 'checked') });
    const run = execFileSync(process.execPath, [path.join(checked.into, 'bundle', 'bin', 'run.mjs')], { encoding: 'utf8' });
    assert.equal(run.trim(), 'post');
    assert.equal(readFileSync(path.join(output, 'bundle', 'bin', 'run.mjs'), 'utf8').trim(), 'console.log("post")');
  } finally {
    registry.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
