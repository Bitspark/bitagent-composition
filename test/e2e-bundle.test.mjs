import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  BundleRegistry,
  canonicalizeBundleDeclaration,
  DIRECTORY_BUNDLE_KIND,
  FILE_BUNDLE_KIND,
  bundleAssemblyKind,
  composeBundleDeclaration,
  decomposeBundleArchive,
  extractBundleArchive,
  parseZip,
  registerBasicComposers,
  registerBundleAssembly,
  registerRepositoryComposer,
  repositoryBundleKind,
} from '../src/index.mjs';

const declaration = (kind, facts = [], slots = {}) => ({ kind, facts, slots });
const commit = '0123456789abcdef0123456789abcdef01234567';

function registryWithBuiltins() {
  const registry = new BundleRegistry();
  registerBasicComposers(registry);
  registerBundleAssembly(registry);
  registerRepositoryComposer(registry);
  return registry;
}

function endToEndDeclaration() {
  const tree = declaration(DIRECTORY_BUNDLE_KIND, [], {
    app: [declaration(DIRECTORY_BUNDLE_KIND, [], {
      entry: [declaration(FILE_BUNDLE_KIND, [
        ['path', 'main.mjs'],
        ['content', 'export default 42;\n'],
      ])],
    })],
    readme: [declaration(FILE_BUNDLE_KIND, [
      ['path', 'README.md'],
      ['content', '# offline fixture\n'],
    ])],
  });
  const repository = declaration(repositoryBundleKind, [
    ['repository', 'Bitspark/e2e-fixture'],
    ['commit', commit],
  ], { tree: [tree] });
  return declaration(bundleAssemblyKind, [['includeFacts', true]], {
    source: [repository],
    notice: [declaration(FILE_BUNDLE_KIND, [
      ['path', 'NOTICE.txt'],
      ['content', 'assembled\n'],
    ])],
  });
}

test('end-to-end recursive materialization and declaration archive are deterministic', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-e2e-bundle-'));
  const firstRegistry = registryWithBuiltins();
  const secondRegistry = registryWithBuiltins();
  try {
    const root = endToEndDeclaration();
    const first = await composeBundleDeclaration({
      declaration: root,
      registry: firstRegistry,
      outDirectory: path.join(directory, 'first'),
    });
    const second = await composeBundleDeclaration({
      declaration: structuredClone(root),
      registry: secondRegistry,
      outDirectory: path.join(directory, 'second'),
    });

    assert.deepEqual(readFileSync(first.archivePath), readFileSync(second.archivePath));
    assert.equal(first.recipeHash, second.recipeHash);
    assert.equal(first.bundleDigest, second.bundleDigest);
    assert.equal(readFileSync(path.join(first.bundle.path, 'source', 'app', 'entry', 'main.mjs'), 'utf8'), 'export default 42;\n');
    assert.equal(readFileSync(path.join(first.bundle.path, 'source', 'readme', 'README.md'), 'utf8'), '# offline fixture\n');
    assert.equal(readFileSync(path.join(first.bundle.path, 'notice', 'NOTICE.txt'), 'utf8'), 'assembled\n');

    const entries = parseZip(readFileSync(first.archivePath));
    assert.deepEqual(entries.map((entry) => entry.name), [
      'bundle-archive.json',
      'bundle-declaration.json',
      'bundle/bundle-manifest.json',
      'bundle/notice/NOTICE.txt',
      'bundle/source/app/entry/main.mjs',
      'bundle/source/readme/README.md',
    ]);
    const declarationEntry = entries.find((entry) => entry.name === 'bundle-declaration.json');
    assert.deepEqual(JSON.parse(declarationEntry.bytes.toString('utf8')), canonicalizeBundleDeclaration(root));

    const extracted = extractBundleArchive({
      archivePath: first.archivePath,
      into: path.join(directory, 'extracted'),
      expectedBundleDigest: first.bundleDigest,
      expectedRecipeHash: first.recipeHash,
    });
    assert.equal(extracted.files.length, 4);
    assert.equal(readFileSync(path.join(extracted.into, 'source', 'app', 'entry', 'main.mjs'), 'utf8'), 'export default 42;\n');

    const decomposed = await decomposeBundleArchive({
      archivePath: first.archivePath,
      into: path.join(directory, 'decomposed'),
      registry: firstRegistry,
      verifyAgainstRegistry: true,
      expectedBundleDigest: first.bundleDigest,
      expectedRecipeHash: first.recipeHash,
    });
    assert.equal(decomposed.bundle, first.bundle);
    assert.equal(readFileSync(path.join(decomposed.into, 'notice', 'NOTICE.txt'), 'utf8'), 'assembled\n');

    const occupied = path.join(directory, 'occupied');
    mkdirSync(occupied, { recursive: true });
    writeFileSync(path.join(occupied, 'marker.txt'), 'keep');
    assert.throws(
      () => extractBundleArchive({ archivePath: first.archivePath, into: occupied }),
      (error) => error?.code === 'archive_invalid',
    );
  } finally {
    firstRegistry.close();
    secondRegistry.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('end-to-end recursive directory materialization supports deep nesting', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-e2e-deep-'));
  const registry = registryWithBuiltins();
  try {
    const depth = 48;
    let nested = declaration(FILE_BUNDLE_KIND, [
      ['path', 'leaf.txt'],
      ['content', 'deep\n'],
    ]);
    for (let index = 0; index < depth; index += 1) nested = declaration(DIRECTORY_BUNDLE_KIND, [], { child: [nested] });
    const output = await composeBundleDeclaration({ declaration: nested, registry, outDirectory: directory });
    let current = output.bundle.path;
    for (let index = 0; index < depth; index += 1) current = path.join(current, 'child');
    assert.equal(readFileSync(path.join(current, 'leaf.txt'), 'utf8'), 'deep\n');
    const archiveNames = parseZip(readFileSync(output.archivePath)).map((entry) => entry.name);
    assert.ok(archiveNames.includes(`bundle/${'child/'.repeat(depth)}leaf.txt`));
  } finally {
    registry.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('end-to-end context and archive path boundaries reject unsafe output', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-e2e-safety-'));
  const registry = new BundleRegistry();
  registry.register('e2e.unsafe/1', {
    async compose(pack, context) {
        const { facts, slots } = pack;
      await context.context().writeFile('../escape.txt', Buffer.from('blocked'));
      return { kind: pack.kind, facts, slots };
    },
  });
  try {
    await assert.rejects(
      () => composeBundleDeclaration({
        declaration: declaration('e2e.unsafe/1'),
        registry,
        outDirectory: directory,
      }),
      (error) => error?.code === 'context_path_invalid',
    );
    await assert.rejects(
      () => composeBundleDeclaration({
        declaration: declaration('e2e.unsafe/1'),
        registry,
        outDirectory: directory,
        archiveName: '../escape.zip',
      }),
      (error) => error?.code === 'archive_path_invalid',
    );
  } finally {
    registry.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
