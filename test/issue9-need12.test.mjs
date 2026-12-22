import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseZip } from '../src/providers/zip-format.mjs';
import { createShippedRepositoryProvider } from '../src/providers/repository/v2.mjs';
import { repositoryArtifactKind, repositoryManifestKind } from '../src/codecs/repository-bundle-provider.mjs';

const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();

test('need 12 composes a repository through the shipped v2 provider without the v1 composer', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bitagent-need12-'));
  const source = path.join(root, 'source');
  const output = path.join(root, 'output');
  mkdirSync(path.join(source, '.bitagent'), { recursive: true });
  writeFileSync(path.join(source, 'README.md'), 'source\n');
  writeFileSync(path.join(source, '.bitagent', 'targets.json'), JSON.stringify({
    targets: {
      build: { commands: { any: [process.execPath, '-e', "require('node:fs').writeFileSync('generated.txt','built\\n')"] } },
      test: { commands: { any: [process.execPath, '-e', "if (require('node:fs').readFileSync('generated.txt','utf8') !== 'built\\n') process.exit(1)"] } },
    },
  }));
  try {
    git(source, ['init', '--quiet']);
    git(source, ['config', 'user.email', 'need12@example.invalid']);
    git(source, ['config', 'user.name', 'Need 12']);
    git(source, ['add', '.']);
    git(source, ['commit', '--quiet', '-m', 'fixture']);
    const commit = git(source, ['rev-parse', 'HEAD']);
    const pick = { id: 'component', role: 'implementation', kind: 'repository', source: { repository: 'fixture/repository', commit }, buildProfile: 'build', runProfile: 'test' };
    const provider = createShippedRepositoryProvider({
      request: { lock: { picks: [pick] } },
      sources: { sources: [{ pickId: pick.id, root: source }] },
      outDirectory: output,
    });
    const result = await provider.compose({ node: { kind: 'bitspark.repository.bundle/1', facts: [], slots: {} } });
    assert.equal(result.archive.kind, repositoryArtifactKind);
    assert.equal(result.manifest.kind, repositoryManifestKind);
    assert.equal(result.components[0].facts.find(([name]) => name === 'id')[1], 'component');
    const archivePath = result.archive.facts.find(([name]) => name === 'uri')[1];
    const entries = parseZip(readFileSync(archivePath)).map((entry) => entry.name);
    assert.ok(entries.includes('bundle/components/component/README.md'));
    assert.ok(entries.includes('bundle/components/component/generated.txt'));
    const manifest = result.manifest.facts.find(([name]) => name === 'json')[1];
    assert.equal(manifest.components[0].id, 'component');
    assert.ok(manifest.files.every((file) => file.producer?.kind === 'bitspark.repository.bundle/1'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
