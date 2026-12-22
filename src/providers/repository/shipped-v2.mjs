import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeZip } from '../zip-format.mjs';
import { canonicalJson } from '../../data/json.mjs';
import { runCommand } from '../command-runner.mjs';
import { repositoryArtifactKind, repositoryComponentKind, repositoryManifestKind, repositoryProviderBundleKind } from '../../codecs/repository-bundle-provider.mjs';

const digest = (value) => `sha256:${createHash('sha256').update(value, 'utf8').digest('hex')}`;
const byteDigest = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const textDigest = (value) => digest(canonicalJson(value));
const pack = (kind, facts = [], slots = {}) => Object.freeze({ kind, facts: Object.freeze(facts.map(([name, value]) => Object.freeze([name, value]))), slots: Object.freeze(slots) });
const commandFor = (target) => target?.commands?.any ?? target?.commands?.[process.platform] ?? undefined;
const unknownEvidence = () => ({ credential: 'unknown', addresses: { status: 'unknown', values: [] } });
const evidenceForTarget = (target) => {
  const secrets = target?.requires?.secrets;
  if (!Array.isArray(secrets)) return unknownEvidence();
  if (secrets.length === 0) return { credential: 'not-used', addresses: { status: 'known', values: [] } };
  const reaches = secrets.map((secret) => secret?.reach).filter((reach) => typeof reach === 'string' && reach.length > 0);
  return {
    credential: 'used',
    addresses: reaches.length === secrets.length ? { status: 'known', values: reaches } : { status: 'unknown', values: [] },
  };
};
const tracked = (root) => execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'buffer' }).toString('utf8').split('\0').filter(Boolean).map((value) => value.replaceAll('\\', '/'));
const headOf = (root) => execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const blobOf = (root, relative) => execFileSync('git', ['-C', root, 'rev-parse', `HEAD:${relative}`], { encoding: 'utf8' }).trim();

async function runLifecycleTarget(targets, name, workspace, signal) {
  if (name === undefined) return [];
  const target = targets?.targets?.[name];
  if (target === undefined) throw Object.assign(new Error(`target ${name} is missing`), { code: 'build_target_missing' });
  const steps = [];
  for (const child of target.children ?? []) steps.push(...await runLifecycleTarget(targets, child, workspace, signal));
  const command = commandFor(target);
  if (command === undefined) return steps;
  const argv = Array.isArray(command) ? command : [command];
  const outcome = await runCommand(argv, { cwd: workspace, signal, env: { ...process.env, npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false' } });
  const step = { name, operation: argv.join(' '), status: outcome.status === 'passed' ? 'passed' : 'failed', exitCode: outcome.exitCode, evidence: evidenceForTarget(target), stdout: Buffer.from(outcome.stdout ?? Buffer.alloc(0)), stderr: Buffer.from(outcome.stderr ?? Buffer.alloc(0)) };
  steps.push(step);
  if (step.status !== 'passed') throw Object.assign(new Error(`target ${name} failed`), { code: 'build_command_failed', details: { target: name, exitCode: step.exitCode } });
  return steps;
}

function copyWorkspace(source, temporaryRoot) {
  mkdirSync(temporaryRoot, { recursive: true });
  cpSync(source, temporaryRoot, { recursive: true, force: true, filter: (candidate) => !candidate.split(path.sep).includes('.git') });
  return temporaryRoot;
}

function filesInWorkspace(root, prefix) {
  const result = [];
  const visit = (candidate, relative) => {
    const stat = lstatSync(candidate);
    if (stat.isDirectory()) { for (const child of readdirSync(candidate).sort()) visit(path.join(candidate, child), relative ? `${relative}/${child}` : child); return; }
    if (!stat.isFile()) return;
    result.push({ path: `${prefix}/${relative}`, bytes: readFileSync(candidate), executable: (stat.mode & 0o111) !== 0 });
  };
  visit(root, '');
  return result;
}

/** A shipped v2 repository provider. It reads Git and runs declared targets directly. */
export function createShippedRepositoryProvider({ request, sources, outDirectory = process.cwd(), into = undefined } = {}) {
  if (request === null || typeof request !== 'object') throw new TypeError('request is required');
  if (sources === null || typeof sources !== 'object') throw new TypeError('sources are required');
  const sourceByPick = new Map((sources.sources ?? []).map((source) => [source.pickId, source.root]));
  return Object.freeze({
    async compose({ node, context, meta } = {}) {
      const signal = context?.signal ?? meta?.signal;
      const temporary = mkdtempSync(path.join(os.tmpdir(), 'bitagent-v2-repository-'));
      if (context?.defer) context.defer(() => rmSync(temporary, { recursive: true, force: true }));
      const rootKind = node?.kind ?? repositoryProviderBundleKind;
      const files = [];
      const inputs = [];
      const components = [];
      const lifecycle = [];
      for (const [index, pick] of (request.lock?.picks ?? []).entries()) {
        const source = sourceByPick.get(pick.id);
        if (typeof source !== 'string') throw Object.assign(new Error(`sources omit pick ${pick.id}`), { code: 'source_selection_invalid' });
        const head = headOf(source);
        if (pick.source?.commit !== undefined && pick.source.commit !== head) throw Object.assign(new Error(`pick ${pick.id} is at ${head}, expected ${pick.source.commit}`), { code: 'source_commit_mismatch' });
        const workspace = copyWorkspace(source, path.join(temporary, pick.id));
        const targetsPath = path.join(workspace, '.bitagent', 'targets.json');
        const targets = (() => { try { return JSON.parse(readFileSync(targetsPath, 'utf8')); } catch { return undefined; } })();
        const buildSteps = await runLifecycleTarget(targets, pick.buildProfile, workspace, signal);
        const testSteps = await runLifecycleTarget(targets, pick.runProfile, workspace, signal);
        const buildStepsScoped = buildSteps.map((step) => ({ ...step, name: `${pick.id}/build/${step.name}` }));
        const testStepsScoped = testSteps.map((step) => ({ ...step, name: `${pick.id}/test/${step.name}` }));
        const pickSteps = [...buildStepsScoped, ...testStepsScoped];
        lifecycle.push(...pickSteps);
        const entries = filesInWorkspace(workspace, `components/${pick.id}`);
        const sourceFiles = new Set(tracked(source));
        const generatedOriginStep = buildStepsScoped.at(-1)?.name
          ?? pickSteps.at(-1)?.name
          ?? `${pick.id}/repository`;
        for (const entry of entries) {
          const relative = entry.path.slice(`components/${pick.id}/`.length);
          let committed = false;
          if (sourceFiles.has(relative)) {
            const committedBytes = execFileSync('git', ['-C', source, 'show', `HEAD:${relative}`]);
            committed = Buffer.compare(entry.bytes, committedBytes) === 0;
          }
          const origin = committed ? { type: 'committed', pick: pick.id, commit: head, blob: blobOf(source, relative) } : { type: 'step', name: generatedOriginStep, kind: rootKind };
          (committed ? inputs : files).push({ ...entry, origin, producer: ['picks', index] });
        }
        components.push({ id: pick.id, pickId: pick.id, role: pick.role, kind: pick.kind, ...(pick.source?.repository ? { repository: pick.source.repository } : {}), commit: head, outputRoots: [`components/${pick.id}`], steps: pickSteps.map(({ name, operation, status, exitCode }) => ({ name, operation, status, exitCode })) });
      }
      const declarationValue = { form: 'bitspark.bundle-declaration/2', kind: rootKind, facts: node?.facts ?? [], slots: node?.slots ?? {} };
      const declaration = canonicalJson(declarationValue);
      const manifestSteps = [...lifecycle.map(({ name, evidence }) => ({ name, kind: rootKind, evidence: evidence ?? unknownEvidence() }))];
      for (const file of files) {
        if (file.origin.type === 'step' && !manifestSteps.some((step) => step.name === file.origin.name)) manifestSteps.push({ name: file.origin.name, kind: rootKind, evidence: unknownEvidence() });
      }
      const byPath = (left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
      const descriptor = (file, role) => ({ path: file.path, size: file.bytes.length, sha256: byteDigest(file.bytes), kind: rootKind, producer: { path: file.producer, kind: rootKind }, origin: file.origin, role, type: 'file', executable: file.executable });
      const manifestFiles = files.map((file) => descriptor(file, 'output')).sort(byPath);
      const manifestInputs = inputs.map((file) => descriptor(file, 'input')).sort(byPath);
      const manifest = { form: 'bitspark.bundle-manifest/2', root: textDigest(declarationValue), lockDigest: textDigest(request.lock ?? {}), kinds: [{ name: rootKind, version: '2.0.0', digest: digest(`bitspark.repository.v2:${rootKind}`) }], steps: manifestSteps, components, files: manifestFiles, ...(manifestInputs.length ? { inputs: manifestInputs } : {}) };
      const archiveMetadata = { form: 'bitspark.bundle-archive/2', format: 'zip', declaration: 'bundle-declaration.json', manifest: 'bundle-manifest.json', root: manifest.root, lockDigest: manifest.lockDigest, files: manifest.files, ...(manifest.inputs === undefined ? {} : { inputs: manifest.inputs }), steps: manifest.steps, entryPolicy: { payloadPrefix: 'bundle/', ...(manifestInputs.length ? { inputPrefix: 'bundle-inputs/' } : {}), outsideManifest: ['bundle-archive.json', 'bundle-declaration.json', 'bundle-manifest.json'] }, policy: { compression: 'store', deterministic: true, sourceDateEpoch: 0 } };
      const archiveBytes = writeZip([{ name: 'bundle-archive.json', bytes: Buffer.from(canonicalJson(archiveMetadata)) }, { name: 'bundle-declaration.json', bytes: Buffer.from(declaration) }, { name: 'bundle-manifest.json', bytes: Buffer.from(canonicalJson(manifest)) }, ...[...files].sort(byPath).map((file) => ({ name: `bundle/${file.path}`, bytes: file.bytes, executable: file.executable })), ...[...inputs].sort(byPath).map((file) => ({ name: `bundle-inputs/${file.path}`, bytes: file.bytes, executable: file.executable }))], 0);
      mkdirSync(outDirectory, { recursive: true });
      const archivePath = path.resolve(outDirectory, 'bundle.zip');
      writeFileSync(archivePath, archiveBytes, { flag: 'wx' });
      const artifact = { uri: archivePath, digest: byteDigest(archiveBytes), size: archiveBytes.length, mediaType: 'application/zip', manifestDigest: byteDigest(Buffer.from(canonicalJson(manifest))) };
      return { facts: [['status', 'succeeded'], ['json', { steps: lifecycle.map((step) => ({ name: step.name, status: step.status, exitCode: step.exitCode })) }]], manifest: pack(repositoryManifestKind, [['json', manifest]]), archive: { kind: repositoryArtifactKind, facts: [['digest', artifact.digest], ['mediaType', artifact.mediaType], ['size', artifact.size], ['uri', artifact.uri], ['manifestDigest', artifact.manifestDigest]], slots: {} }, components: components.map((component) => pack(repositoryComponentKind, [['id', component.id], ['json', component]])) };
    },
    async decompose({ archive } = {}) {
      const values = new Map((archive?.facts ?? []).map(([name, value]) => [name, value]));
      const archivePath = values.get('uri');
      if (typeof archivePath !== 'string' || archivePath.length === 0) throw new TypeError('repository archive artifact must contain a uri fact');
      const bytes = readFileSync(archivePath);
      const actual = byteDigest(bytes);
      if (values.get('digest') !== actual) throw Object.assign(new Error('repository archive digest differs from expected digest'), { code: 'bundle_digest_mismatch' });
      if (into !== undefined) mkdirSync(into, { recursive: true });
      return { facts: [['status', 'verified'], ['json', { archivePath, digest: actual, size: bytes.length }]], slots: {} };
    },
  });
}
