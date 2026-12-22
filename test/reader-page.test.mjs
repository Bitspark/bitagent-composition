import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { composeBundle, parseZip } from '../src/providers/repository-composition.mjs';
import { renderBundleReaderPage } from '../src/providers/bundle-reader-page.mjs';
import { createBundleRequest, createLock, digestLock } from '../src/data/composition/model.mjs';

function git(root, ...args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function readerRepository(parent) {
  const root = path.join(parent, 'reader-source');
  mkdirSync(path.join(root, '.bitagent'), { recursive: true });
  writeFileSync(path.join(root, 'repository-role.json'), JSON.stringify({ schema: 'bitspark.repository-role/v1', role: 'reader-source', serves: [], uses: [] }));
  writeFileSync(path.join(root, '.bitagent', 'targets.json'), JSON.stringify({ form: 'bitspark.repository-targets/v1', sources: [], targets: { test: { purpose: 'test', commands: { any: ['node', '--version'] } } } }));
  writeFileSync(path.join(root, 'questions.txt'), 'Which facts are in this bundle?\n');
  git(root, 'init');
  git(root, 'config', 'user.email', 'reader@example.invalid');
  git(root, 'config', 'user.name', 'reader fixture');
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'reader fixture');
  return { root, commit: git(root, 'rev-parse', 'HEAD') };
}

function readerRequest(repository, archivePath) {
  const lock = createLock({
    compositionId: 'reader-page-composition',
    family: 'reader-page',
    product: 'reader-page-product',
    title: 'Reader page fixture',
    picks: [{
      id: 'source',
      role: 'source',
      kind: 'interface',
      version: '1.0.0',
      exclusive: true,
      source: { type: 'git', repository: 'example.invalid/reader-source', url: 'https://example.invalid/reader-source.git', commit: repository.commit },
    }],
  });
  return createBundleRequest({
    lock,
    expectedLockDigest: digestLock(lock),
    output: { archivePath, format: 'zip', mode: 'source', includeEvidence: false, includeTestReports: true, rootDirectory: 'reader-bundle' },
    build: { installDependencies: false, runTests: false, failOnTestFailure: true, cleanCheckout: true, cachePolicy: 'disabled', sourceDateEpoch: 0 },
    verification: { verifyGitCommit: true, verifyTreeDigest: false, verifyInterfaceClaims: true, reopenArchive: true },
    execution: { network: 'off' },
  });
}

test('source archives include a deterministic reader page generated from the manifest', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bitagent-reader-page-'));
  try {
    const repository = readerRepository(directory);
    const request = readerRequest(repository, 'bundle.zip');
    const sources = { form: 'bitagent.composition.sources/1', lockDigest: digestLock(request.lock), sources: [{ pickId: 'source', root: repository.root }] };
    const first = await composeBundle({ request, sources, outDirectory: path.join(directory, 'first') });
    const firstEntries = parseZip(readFileSync(first.archivePath));
    const reader = firstEntries.find((entry) => entry.name === 'reader-bundle/README.md');
    assert.ok(reader);
    const text = reader.bytes.toString('utf8');
    assert.match(text, /## Contents/);
    assert.match(text, /## Components/);
    assert.match(text, /## Unpack/);
    assert.match(text, /executable bits/);
    assert.match(text, /symbolic-link targets/);
    assert.match(text, /plain unzip/);
    assert.match(text, /node reader-bundle\/verify-tree\.mjs/);
    assert.match(text, /## Run/);
    assert.match(text, /## Reports/);
    assert.match(text, /passed=0; failed=0; skipped=0/);
    assert.match(text, /## Machine requirements/);
    assert.match(text, /## Verification/);
    assert.match(text, /verify --archive <archive> --into <folder>/);
    assert.match(text, /verify --tree <folder>/);
    assert.match(text, /reader-page-composition/);
    assert.match(text, /Title: Reader page fixture/);
    assert.match(text, new RegExp(repository.commit));
    assert.doesNotMatch(text, /reader-bundle\/components\/source\/questions\.txt/);
    assert.ok(text.length < 20_000, `reader page unexpectedly large: ${text.length}`);

    const manifestEntry = firstEntries.find((entry) => entry.name === 'reader-bundle/manifest.json');
    const manifest = JSON.parse(manifestEntry.bytes.toString('utf8'));
    assert.equal(manifest.title, 'Reader page fixture');
    const descriptor = manifest.files.find((file) => file.path === 'reader-bundle/README.md');
    assert.deepEqual(descriptor, {
      path: 'reader-bundle/README.md',
      size: reader.bytes.length,
      sha256: first.manifest.files.find((file) => file.path === 'reader-bundle/README.md').sha256,
      executable: false,
      kind: 'metadata',
      type: 'file',
    });

    const second = await composeBundle({ request, sources, outDirectory: path.join(directory, 'second') });
    assert.deepEqual(readFileSync(first.archivePath), readFileSync(second.archivePath));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('reader report summaries identify the runtime and use test-case counts', () => {
  const page = renderBundleReaderPage({
    bundleId: 'reader-summary',
    compositionId: 'reader-summary',
    family: 'reader',
    product: 'summary',
    mode: 'runtime',
    lockDigest: 'sha256:lock',
    tool: { repository: 'example.invalid/tool', commit: 'abc123', version: '1.0.0' },
    components: [],
    files: [],
    commands: [],
    requirements: { facts: [], needs: [] },
    reproducibility: { limitations: [] },
  }, {
    reports: [{
      pickId: 'runtime',
      commands: [{ argv: ['npm', 'test'] }],
      runtime: 'node 24.11.0 on linux/x64',
      status: 'passed',
      counts: { total: 1, passed: 1, failed: 0, skipped: 0 },
      testCounts: { total: 33, passed: 33, failed: 0, skipped: 0 },
      reason: 'all tests passed',
    }],
  });
  assert.match(page, /command="npm" "test"/);
  assert.match(page, /runtime=node 24\.11\.0 on linux\/x64/);
  assert.match(page, /status=passed/);
  assert.match(page, /passed=33; failed=0; skipped=0/);
  assert.match(page, /reason=all tests passed/);
  assert.doesNotMatch(page, /passed=1; failed=0; skipped=0/);
});

