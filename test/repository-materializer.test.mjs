import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { BundleRegistry, registerRepositoryMaterializer } from '../src/index.mjs';

const declaration = (kind, facts = [], slots = {}) => ({ kind, facts, slots });
const fact = (name, value) => [name, value];
const commit = '0123456789abcdef0123456789abcdef01234567';

test('repository materializer copies an offline tree and preserves identity facts', async () => {
  const registry = registerRepositoryMaterializer(new BundleRegistry());
  try {
    registry.register('fixture.tree/1', {
      async materialize(facts, slots, context) {
        await context.output.writeFile('README.md', Buffer.from('snapshot'));
        await context.output.writeFile('src/main.txt', Buffer.from('source'));
        return { facts };
      },
    });
    const result = await registry.bundle(declaration('bitspark.repository/1', [fact('commit', commit), fact('repository', 'Bitspark/example')], {
      tree: declaration('fixture.tree/1', [fact('label', 'tree')]),
    }));
    assert.equal(readFileSync(path.join(result.path, 'README.md'), 'utf8'), 'snapshot');
    assert.equal(readFileSync(path.join(result.path, 'src', 'main.txt'), 'utf8'), 'source');
    assert.deepEqual(result.facts, [fact('commit', commit), fact('repository', 'Bitspark/example')]);
  } finally {
    registry.close();
  }
});

test('repository materializer requires a tree slot and a full lower-case commit', async () => {
  const registry = registerRepositoryMaterializer(new BundleRegistry());
  try {
    registry.register('fixture.tree/1', { async materialize(facts, slots, context) { await context.output.writeFile('file', Buffer.from('tree')); return { facts }; } });
    await assert.rejects(() => registry.bundle(declaration('bitspark.repository/1', [fact('commit', commit), fact('repository', 'repo')])), /requires exactly one materialized tree slot/);
    await assert.rejects(() => registry.bundle(declaration('bitspark.repository/1', [fact('commit', commit.toUpperCase()), fact('repository', 'repo')], {
      tree: declaration('fixture.tree/1'),
    })), /lower-case full Git SHA-1/);
  } finally {
    registry.close();
  }
});

