import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  BundleRegistry,
  DIRECTORY_BUNDLE_KIND,
  FILE_BUNDLE_KIND,
  registerBasicComposers,
} from '../src/index.mjs';

const declaration = (kind, facts = [], slots = {}) => ({ kind, facts, slots });

test('built-in file composer writes UTF-8 content and reports its digest', async () => {
  const registry = registerBasicComposers(new BundleRegistry());
  try {
    const bundle = await registry.compose(declaration(FILE_BUNDLE_KIND, [
      ['path', 'nested/hello.txt'],
      ['content', 'hello'],
    ]));
    assert.equal(readFileSync(path.join(bundle.path, 'nested', 'hello.txt'), 'utf8'), 'hello');
    assert.deepEqual(bundle.facts, [
      ['executable', false],
      ['path', 'nested/hello.txt'],
      ['sha256', 'sha256:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'],
      ['size', 5],
    ]);
  } finally {
    registry.close();
  }
});

test('built-in file composer supports base64 and executable mode', async () => {
  const registry = registerBasicComposers(new BundleRegistry());
  try {
    const bundle = await registry.compose(declaration(FILE_BUNDLE_KIND, [
      ['path', 'bin/run'],
      ['content', 'aGVsbG8='],
      ['encoding', 'base64'],
      ['executable', true],
    ]));
    const file = path.join(bundle.path, 'bin', 'run');
    assert.equal(readFileSync(file, 'utf8'), 'hello');
    if (process.platform !== 'win32') assert.notEqual(statSync(file).mode & 0o111, 0);
  } finally {
    registry.close();
  }
});

test('built-in directory composer composes child roots by slot scope', async () => {
  const registry = registerBasicComposers(new BundleRegistry());
  try {
    const bundle = await registry.compose(declaration(DIRECTORY_BUNDLE_KIND, [], {
      root: [declaration(FILE_BUNDLE_KIND, [
        ['path', 'README.txt'],
        ['content', 'root'],
      ])],
      bin: [declaration(FILE_BUNDLE_KIND, [
        ['path', 'run'],
        ['content', 'script'],
      ])],
    }));
    assert.equal(readFileSync(path.join(bundle.path, 'root', 'README.txt'), 'utf8'), 'root');
    assert.equal(readFileSync(path.join(bundle.path, 'bin', 'run'), 'utf8'), 'script');
    assert.deepEqual(bundle.facts, [['entries', ['bin', 'root']]]);
  } finally {
    registry.close();
  }
});

test('built-in directory composer merges ordered children within one port', async () => {
  const registry = registerBasicComposers(new BundleRegistry());
  try {
    const bundle = await registry.compose(declaration(DIRECTORY_BUNDLE_KIND, [], {
      assets: [
        declaration(FILE_BUNDLE_KIND, [['path', 'one.txt'], ['content', 'one']]),
        declaration(FILE_BUNDLE_KIND, [['path', 'two.txt'], ['content', 'two']]),
      ],
    }));
    assert.equal(readFileSync(path.join(bundle.path, 'assets', 'one.txt'), 'utf8'), 'one');
    assert.equal(readFileSync(path.join(bundle.path, 'assets', 'two.txt'), 'utf8'), 'two');
  } finally {
    registry.close();
  }
});

test('built-in composer registration rejects a duplicate kind', () => {
  const registry = registerBasicComposers(new BundleRegistry());
  try {
    assert.throws(() => registerBasicComposers(registry), /already registered/i);
  } finally {
    registry.close();
  }
});

test('built-in composers decompose recursively through file and directory slots', async () => {
  const registry = registerBasicComposers(new BundleRegistry());
  try {
    const bundle = await registry.compose(declaration(DIRECTORY_BUNDLE_KIND, [], {
      root: [declaration(FILE_BUNDLE_KIND, [['path', 'README.txt'], ['content', 'root']])],
    }));
    const logical = await registry.decompose(bundle);
    assert.equal(logical.kind, DIRECTORY_BUNDLE_KIND);
    assert.equal(logical.slots.root[0].kind, FILE_BUNDLE_KIND);
    assert.deepEqual(logical.slots.root[0].facts, [
      ['content', 'cm9vdA=='],
      ['encoding', 'base64'],
      ['path', 'README.txt'],
    ]);
  } finally {
    registry.close();
  }
});
