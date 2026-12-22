import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, lstatSync, mkdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeZip } from '../zip-format.mjs';
import { canonicalJson } from '../../data/json.mjs';
import { runCommand } from '../command-runner.mjs';
import { repositoryArtifactKind, repositoryComponentKind, repositoryLockKind, repositoryManifestKind, repositoryPickKind, repositoryProviderBundleKind } from '../../codecs/repository-bundle-provider.mjs';

const digest = (value) => `sha256:${createHash('sha256').update(value, 'utf8').digest('hex')}`;
const byteDigest = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const textDigest = (value) => digest(canonicalJson(value));
const PACKAGE = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
const MAX_COMMAND_OUTPUT_BYTES = 32 * 1024 * 1024;
const pack = (kind, facts = [], slots = {}) => Object.freeze({ kind, facts: Object.freeze(facts.map(([name, value]) => Object.freeze([name, value]))), slots: Object.freeze(slots) });
const commandFor = (target) => target?.commands?.any ?? target?.commands?.[process.platform] ?? undefined;
const unknownEvidence = () => ({ credential: 'unknown', addresses: { status: 'unknown', values: [] } });
// Target declarations describe requested capabilities. They are not observations
// of what a command actually used or reached. This provider has no tracing
// surface, so every shipped command remains explicitly unknown.
const evidenceForTarget = () => unknownEvidence();
const tracked = (root) => execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'buffer' }).toString('utf8').split('\0').filter(Boolean).map((value) => value.replaceAll('\\', '/'));
const assertNoGitlinks = (root) => {
  const staged = execFileSync('git', ['-C', root, 'ls-files', '--stage', '-z'], { encoding: 'buffer' }).toString('utf8');
  for (const record of staged.split('\0').filter(Boolean)) {
    const separator = record.indexOf('\t');
    if (separator < 0) continue;
    const mode = record.slice(0, separator).trim().split(/\s+/)[0];
    if (mode === '160000') throw Object.assign(new Error(`repository source contains a submodule ${record.slice(separator + 1)}`), { code: 'source_symlink' });
  }
};
const trackedSymlinks = (root) => execFileSync('git', ['-C', root, 'ls-files', '-s', '-z'], { encoding: 'buffer' }).toString('utf8').split('\0').filter(Boolean).flatMap((entry) => {
  const tab = entry.indexOf('\t');
  if (tab < 0 || !entry.startsWith('120000 ')) return [];
  return [entry.slice(tab + 1).replaceAll('\\', '/')];
});
const headOf = (root) => execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const blobOf = (root, relative) => execFileSync('git', ['-C', root, 'rev-parse', `HEAD:${relative}`], { encoding: 'utf8' }).trim();

function workspaceSnapshot(root) {
  const result = new Map();
  const visit = (candidate, relative) => {
    const stat = lstatSync(candidate);
    if (stat.isDirectory()) {
      for (const child of readdirSync(candidate).sort()) visit(path.join(candidate, child), relative ? `${relative}/${child}` : child);
      return;
    }
    if (stat.isSymbolicLink()) {
      const target = readlinkSync(candidate, 'utf8').replaceAll('\\', '/');
      result.set(relative, `symlink:${target}`);
      return;
    }
    if (stat.isFile()) result.set(relative, `file:${byteDigest(readFileSync(candidate))}`);
  };
  visit(root, '');
  return result;
}
const versionParts = (value) => {
  const match = String(value ?? '').match(/\d+(?:\.\d+)*/);
  return match === null ? undefined : match[0].split('.').map(Number);
};
const compareVersions = (actual, required) => {
  const left = versionParts(actual);
  const right = versionParts(required);
  if (left === undefined || right === undefined) return undefined;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
};
const machineFacts = () => ({
  os: process.platform,
  architecture: process.arch,
  node: process.versions.node,
  ...(findProgram('npm') === undefined ? {} : { npm: programVersion(findProgram('npm')) }),
  ...(findProgram('git') === undefined ? {} : { git: programVersion(findProgram('git'))?.replace(/^git version\s+/iu, '') }),
  executor: process.env.BITAGENT_EXECUTOR ?? 'local',
});
function findProgram(program) {
  if (typeof program !== 'string' || program.trim() === '') return undefined;
  if (path.isAbsolute(program) || program.includes('/') || program.includes('\\')) return existsSync(program) ? program : undefined;
  try {
    const resolver = process.platform === 'win32' ? 'where.exe' : 'which';
    const output = execFileSync(resolver, [program], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const candidate = output.split(/\r?\n/u).find(Boolean);
    return candidate === undefined || !existsSync(candidate) ? undefined : candidate;
  } catch {
    return undefined;
  }
}
function programVersion(program) {
  try {
    return execFileSync(program, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return undefined;
  }
}
function requirementFailure(targetName, requirement, details = {}, message = undefined) {
  const error = new Error(message ?? `target ${targetName} requirement is not satisfied`);
  error.code = 'build_requirements_unsatisfied';
  error.details = { target: targetName, requirement, ...details };
  throw error;
}

// Repository targets may declare requirements whose observation belongs to a
// provider outside this runner. Keep a safe summary in the manifest without
// copying an address or secret value into a second record.
function uncheckedRequirement(targetName, requirement) {
  const kind = requirement !== null && typeof requirement === 'object'
    ? (Object.hasOwn(requirement, 'address')
      ? 'address'
      : (Object.hasOwn(requirement, 'secret')
        ? 'secret'
        : (Object.hasOwn(requirement, 'repository') ? 'repository' : 'need')))
    : 'need';
  return {
    target: targetName,
    kind,
    status: 'unchecked',
    reason: 'shipped repository runner cannot observe this requirement',
  };
}

function checkTargetRequirements(target, targetName) {
  const facts = machineFacts();
  const unchecked = [];
  for (const requirement of target?.requires?.facts ?? []) {
    const actual = facts[requirement?.name];
    if (typeof actual !== 'string') {
      if (requirement?.optional === true) continue;
      requirementFailure(targetName, requirement, { category: 'fact', actual });
    }
    const requiredVersion = requirement?.atLeast ?? requirement?.version;
    const comparison = requirement?.equals !== undefined
      ? actual === requirement.equals ? 0 : undefined
      : compareVersions(actual, requiredVersion);
    if (comparison === undefined || comparison < 0) requirementFailure(targetName, requirement, { category: 'fact', actual });
  }
  for (const rawNeed of target?.requires?.needs ?? []) {
    const need = typeof rawNeed === 'string'
      ? (() => { const match = rawNeed.trim().match(/^([^\s]+)(?:\s*>=\s*(\S+))?$/u); return match === null ? { value: rawNeed } : { program: match[1], version: match[2] }; })()
      : rawNeed;
    if (need?.program !== undefined) {
      const executable = findProgram(need.program);
      if (executable === undefined) {
        if (need.optional === true) continue;
        requirementFailure(targetName, rawNeed, { category: 'program', program: need.program, reason: 'missing' }, `target ${targetName} requires program ${need.program}, which is not available`);
      }
      if (need.version !== undefined) {
        const actual = programVersion(executable);
        const comparison = compareVersions(actual, need.version);
        if (comparison === undefined || comparison < 0) requirementFailure(targetName, rawNeed, { category: 'program', program: need.program, requiredVersion: need.version, actualVersion: actual }, `target ${targetName} requires program ${need.program} version ${need.version}`);
      }
      continue;
    }
    // Address, secret, and repository needs are declarations for a provider
    // that can observe them. They remain in `requirements.needs`, while this
    // runner records that it did not check them instead of refusing execution.
    unchecked.push(uncheckedRequirement(targetName, rawNeed));
  }
  return unchecked;
}

function targetReaches(targets, name, wanted, active = new Set()) {
  if (name === undefined || active.has(name)) return false;
  if (name === wanted) return true;
  const target = targets?.targets?.[name];
  if (target === undefined) return false;
  active.add(name);
  const reaches = (target.children ?? []).some((child) => targetReaches(targets, child, wanted, active));
  active.delete(name);
  return reaches;
}

async function runLifecycleTarget(targets, name, workspace, signal, limits, environment = {}) {
  if (name === undefined) return [];
  const target = targets?.targets?.[name];
  if (target === undefined) throw Object.assign(new Error(`target ${name} is missing`), { code: 'build_target_missing' });
  const steps = [];
  for (const child of target.children ?? []) steps.push(...await runLifecycleTarget(targets, child, workspace, signal, limits, environment));
  const command = commandFor(target);
  if (command === undefined) return steps;
  const uncheckedRequirements = checkTargetRequirements(target, name);
  const argv = Array.isArray(command) ? command : [command];
  const before = workspaceSnapshot(workspace);
  const startedAt = Date.now();
  const outcome = await runCommand(argv, { cwd: workspace, signal, timeoutMs: limits.timeoutMs ?? undefined, maxStdoutBytes: MAX_COMMAND_OUTPUT_BYTES, maxStderrBytes: MAX_COMMAND_OUTPUT_BYTES, env: { ...process.env, ...environment, npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false' } });
  const stdout = Buffer.from(outcome.stdout ?? Buffer.alloc(0));
  const stderr = Buffer.from(outcome.stderr ?? Buffer.alloc(0));
  const after = workspaceSnapshot(workspace);
  const changedPaths = [...after].filter(([relative, value]) => before.get(relative) !== value).map(([relative]) => relative);
  const step = { name, target: name, command: argv, operation: argv.join(' '), status: outcome.status === 'passed' ? 'passed' : 'failed', exitCode: outcome.exitCode, durationMs: Date.now() - startedAt, commandStatus: outcome.status, changedPaths, evidence: evidenceForTarget(target), stdout, stderr, stdoutDigest: byteDigest(stdout), stderrDigest: byteDigest(stderr), limits: { timeoutMs: limits.timeoutMs ?? null, maxStdoutBytes: MAX_COMMAND_OUTPUT_BYTES, maxStderrBytes: MAX_COMMAND_OUTPUT_BYTES, network: limits.network }, ...(uncheckedRequirements.length === 0 ? {} : { uncheckedRequirements }) };
  steps.push(step);
  if (step.status !== 'passed') {
    const code = step.commandStatus === 'timed_out' ? 'execution_timeout' : (step.commandStatus === 'spawn_failed' ? 'command_not_found' : 'build_command_failed');
    const detail = step.commandStatus === 'timed_out' ? `target ${name} timed out` : (step.commandStatus === 'spawn_failed' ? `target ${name} could not start: ${argv[0]}` : `target ${name} failed`);
    throw Object.assign(new Error(detail), { code, details: { target: name, command: argv, exitCode: step.exitCode, commandStatus: step.commandStatus } });
  }
  return steps;
}

function copyWorkspace(source, temporaryRoot, trackedFiles) {
  mkdirSync(temporaryRoot, { recursive: true });
  for (const relative of trackedFiles) {
    const sourcePath = path.join(source, ...relative.split('/'));
    const destination = path.join(temporaryRoot, ...relative.split('/'));
    mkdirSync(path.dirname(destination), { recursive: true });
    cpSync(sourcePath, destination, { recursive: true, force: true, verbatimSymlinks: true });
  }
  return temporaryRoot;
}

function copyTrackedTree(source, destination) {
  mkdirSync(destination, { recursive: true });
  for (const relative of tracked(source)) {
    const sourcePath = path.join(source, ...relative.split('/'));
    const stat = lstatSync(sourcePath);
    if (!stat.isFile()) continue;
    const target = path.join(destination, ...relative.split('/'));
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(sourcePath));
  }
}

function targetSourceEnvironment(targets, request, sourceByPick, handedInputs, workspace) {
  const environment = {};
  const mounts = [];
  for (const source of targets?.sources ?? []) {
    const candidates = (request.lock?.picks ?? []).filter((pick) => pick.source?.repository === source.repository && (pick.role === source.role || pick.kind === source.role));
    const handed = (handedInputs ?? []).find((input) => input?.name === source.id);
    if (candidates.length > 1 || (candidates.length === 0 && handed === undefined)) throw Object.assign(new Error(candidates.length > 1 ? `target source ${source.id} is ambiguous` : `target source ${source.id} is not handed in`), { code: candidates.length > 1 ? 'build_source_ambiguous' : 'build_source_missing' });
    const root = handed?.root ?? sourceByPick.get(candidates[0].id);
    if (typeof root !== 'string') throw Object.assign(new Error(`target source ${source.id} has no handed-over checkout`), { code: 'build_source_missing' });
    const destination = path.join(workspace, '.bitagent', 'target-sources', source.id);
    copyTrackedTree(root, destination);
    environment[source.pathVariable] = destination;
    const pick = handed === undefined ? candidates[0] : undefined;
    let commit;
    try { commit = headOf(root); } catch { commit = undefined; }
    mounts.push({ id: source.id, root, destination, pick, ...(commit === undefined ? {} : { commit }) });
  }
  return { environment, mounts };
}

function handedOrigin(name, bytes, { commit, blob } = {}) {
  return {
    type: 'handed',
    name,
    digest: byteDigest(bytes),
    ...(typeof commit === 'string' && commit.length > 0 ? { commit } : {}),
    ...(typeof blob === 'string' && blob.length > 0 ? { blob } : {}),
  };
}

function collectHandedInputs(sources, lock = {}) {
  const result = [];
  const declarations = Array.isArray(lock?.inputs) ? lock.inputs : [];
  const byName = new Map(declarations.map((input) => [input?.name, input]));
  const handoffs = Array.isArray(sources.inputs) ? sources.inputs : [];
  const handoffByName = new Map();
  for (const input of handoffs) {
    if (input === null || typeof input !== 'object' || typeof input.name !== 'string' || typeof input.root !== 'string' || input.name.length === 0) {
      throw Object.assign(new Error('handed input declaration is invalid'), { code: 'input_missing' });
    }
    if (handoffByName.has(input.name)) throw Object.assign(new Error(`handed input ${input.name} is declared more than once`), { code: 'input_missing', details: { name: input.name } });
    handoffByName.set(input.name, input);
  }
  for (const declaration of declarations) {
    if (declaration === null || typeof declaration !== 'object' || typeof declaration.name !== 'string' || declaration.name.length === 0) continue;
    const handoff = handoffByName.get(declaration.name);
    if (handoff === undefined) throw Object.assign(new Error(`sources omit lock input ${declaration.name}`), { code: 'input_missing', details: { name: declaration.name } });
    let stat;
    try { stat = lstatSync(path.resolve(handoff.root)); } catch (error) {
      throw Object.assign(new Error(`cannot read handed input ${declaration.name}`), { code: 'input_missing', details: { name: declaration.name, cause: error } });
    }
    if (!stat.isFile() || stat.isSymbolicLink()) throw Object.assign(new Error(`handed input ${declaration.name} is not a regular file`), { code: 'input_missing', details: { name: declaration.name } });
    const bytes = readFileSync(path.resolve(handoff.root));
    const actual = byteDigest(bytes);
    if (typeof declaration.digest === 'string' && declaration.digest !== actual) throw Object.assign(new Error(`input ${declaration.name} digest differs from the lock`), { code: 'input_digest_mismatch', details: { name: declaration.name, expected: declaration.digest, actual } });
  }
  for (const input of sources.inputs ?? []) {
    if (input === null || typeof input !== 'object' || typeof input.name !== 'string' || typeof input.root !== 'string') continue;
    const root = path.resolve(input.root);
    let stat;
    try { stat = lstatSync(root); } catch (error) {
      throw Object.assign(new Error(`cannot read handed input ${input.name}`), { code: 'input_missing', details: { name: input.name, cause: error } });
    }
    let commit;
    try { commit = headOf(root); } catch { commit = undefined; }
    if (stat.isFile() && !stat.isSymbolicLink()) {
      const bytes = readFileSync(root);
      result.push({ path: input.name.replaceAll('\\', '/'), bytes, executable: (stat.mode & 0o111) !== 0, origin: handedOrigin(input.name, bytes), producer: [], name: input.name, root });
      continue;
    }
    if (!stat.isDirectory()) throw Object.assign(new Error(`handed input ${input.name} is not a regular file or directory`), { code: 'input_missing', details: { name: input.name } });
    let names;
    try { names = tracked(root); } catch { names = undefined; }
    if (names === undefined) {
      const walk = (directory, relative = '') => {
        for (const entry of readdirSync(directory).sort()) {
          if (entry === '.git') continue;
          const child = path.join(directory, entry);
          const childRelative = relative ? `${relative}/${entry}` : entry;
          const childStat = lstatSync(child);
          if (childStat.isDirectory()) walk(child, childRelative);
          else if (childStat.isFile()) {
            const bytes = readFileSync(child);
            result.push({ path: `${input.name}/${childRelative}`, bytes, executable: (childStat.mode & 0o111) !== 0, origin: handedOrigin(input.name, bytes), producer: [], name: input.name, root, relative: childRelative });
          }
        }
      };
      walk(root);
    } else for (const relative of names) {
      const child = path.join(root, ...relative.split('/'));
      const childStat = lstatSync(child);
      if (childStat.isFile()) {
        const bytes = readFileSync(child);
        let blob;
        try { blob = blobOf(root, relative); } catch { blob = undefined; }
        result.push({ path: `${input.name}/${relative}`, bytes, executable: (childStat.mode & 0o111) !== 0, origin: handedOrigin(input.name, bytes, { commit, blob }), producer: [], name: input.name, root, relative });
      }
    }
  }
  return result;
}

function filesInWorkspace(root, prefix) {
  const result = [];
  const visit = (candidate, relative) => {
    const stat = lstatSync(candidate);
    if (stat.isDirectory()) { for (const child of readdirSync(candidate).sort()) visit(path.join(candidate, child), relative ? `${relative}/${child}` : child); return; }
    if (stat.isSymbolicLink()) {
      const target = readlinkSync(candidate, 'utf8').replaceAll('\\', '/');
      result.push({ path: `${prefix}/${relative}`, bytes: Buffer.from(target, 'utf8'), type: 'symlink', target, executable: false });
      return;
    }
    if (!stat.isFile()) return;
    result.push({ path: `${prefix}/${relative}`, bytes: readFileSync(candidate), type: 'file', executable: (stat.mode & 0o111) !== 0 });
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
      const inputs = collectHandedInputs(sources, request.lock);
      const components = [];
      const lifecycle = [];
      const commands = [];
      const requirements = { facts: [], needs: [], unchecked: [] };
      const limits = { timeoutMs: request.execution?.timeoutMs ?? null, maxStdoutBytes: MAX_COMMAND_OUTPUT_BYTES, maxStderrBytes: MAX_COMMAND_OUTPUT_BYTES, network: request.execution?.network ?? request.lock?.policy?.network ?? 'off' };
      for (const [index, pick] of (request.lock?.picks ?? []).entries()) {
        const source = sourceByPick.get(pick.id);
        if (typeof source !== 'string') throw Object.assign(new Error(`sources omit pick ${pick.id}`), { code: 'source_selection_invalid' });
        const head = headOf(source);
        if (pick.source?.commit !== undefined && pick.source.commit !== head) throw Object.assign(new Error(`pick ${pick.id} is at ${head}, expected ${pick.source.commit}`), { code: 'source_commit_mismatch' });
        assertNoGitlinks(source);
        const sourceFiles = tracked(source);
        const symlink = trackedSymlinks(source)[0];
        if (symlink !== undefined) throw Object.assign(new Error(`pick ${pick.id} contains a tracked symbolic link: ${symlink}`), { code: 'source_symlink', details: { pickId: pick.id, path: symlink } });
        const workspace = copyWorkspace(source, path.join(temporary, pick.id), sourceFiles);
        const targetsPath = path.join(workspace, '.bitagent', 'targets.json');
        const targets = (() => { try { return JSON.parse(readFileSync(targetsPath, 'utf8')); } catch { return undefined; } })();
        const targetSources = targetSourceEnvironment(targets, request, sourceByPick, sources.inputs, workspace);
        const environment = targetSources.environment;
        const installSteps = targets?.targets?.install !== undefined && !targetReaches(targets, pick.buildProfile, 'install')
          ? await runLifecycleTarget(targets, 'install', workspace, signal, limits, environment)
          : [];
        const buildSteps = [...installSteps, ...await runLifecycleTarget(targets, pick.buildProfile, workspace, signal, limits, environment)];
        const testSteps = await runLifecycleTarget(targets, pick.runProfile, workspace, signal, limits, environment);
        const buildStepsScoped = buildSteps.map((step) => ({ ...step, name: `${pick.id}/build/${step.name}` }));
        const testStepsScoped = testSteps.map((step) => ({ ...step, name: `${pick.id}/test/${step.name}` }));
        const pickSteps = [...buildStepsScoped, ...testStepsScoped];
        lifecycle.push(...pickSteps);
        for (const step of pickSteps) {
          const target = targets?.targets?.[step.target];
          const unchecked = step.uncheckedRequirements ?? [];
          const requires = { facts: [...(target?.requires?.facts ?? [])], needs: [...(target?.requires?.needs ?? [])], ...(unchecked.length === 0 ? {} : { unchecked }) };
          requirements.facts.push(...requires.facts);
          requirements.needs.push(...requires.needs);
          requirements.unchecked.push(...unchecked);
          commands.push({ name: step.name, pick: pick.id, target: step.target, phase: step.name.startsWith(`${pick.id}/test/`) ? 'test' : 'build', argv: step.command, status: step.status, commandStatus: step.commandStatus, exitCode: step.exitCode, durationMs: step.durationMs, stdoutDigest: step.stdoutDigest, stderrDigest: step.stderrDigest, limits: step.limits, requires });
        }
        const entries = filesInWorkspace(workspace, `components/${pick.id}`);
        if (entries.length === 0) {
          throw Object.assign(new Error(`pick ${pick.id} produced no output files`), { code: 'output_empty', details: { pickId: pick.id, path: `components/${pick.id}` } });
        }
        const sourceFileSet = new Set(sourceFiles);
        const generatedOriginStep = buildStepsScoped.at(-1)?.name
          ?? pickSteps.at(-1)?.name
          ?? `${pick.id}/repository`;
        for (const entry of entries) {
          const relative = entry.path.slice(`components/${pick.id}/`.length);
          const targetSourcePrefix = '.bitagent/target-sources/';
          if (relative.startsWith(targetSourcePrefix)) {
            const mounted = relative.slice(targetSourcePrefix.length);
            const separator = mounted.indexOf('/');
            const sourceId = separator < 0 ? mounted : mounted.slice(0, separator);
            const sourceRelative = separator < 0 ? '' : mounted.slice(separator + 1);
            const mount = targetSources.mounts.find((candidate) => candidate.id === sourceId);
            if (mount === undefined || sourceRelative.length === 0) throw Object.assign(new Error(`target source ${sourceId} produced an invalid mounted path`), { code: 'build_source_missing', details: { pickId: pick.id, source: sourceId, path: relative } });
            let origin;
            if (mount.pick !== undefined && typeof mount.commit === 'string') {
              let blob;
              try { blob = blobOf(mount.root, sourceRelative); } catch { blob = undefined; }
              origin = { type: 'committed', pick: mount.pick.id, commit: mount.commit, ...(blob === undefined ? {} : { blob }) };
            } else {
              let blob;
              try { blob = blobOf(mount.root, sourceRelative); } catch { blob = undefined; }
              origin = handedOrigin(sourceId, entry.bytes, { commit: mount.commit, blob });
            }
            const inputPath = `${sourceId}/${sourceRelative}`;
            const existing = inputs.find((candidate) => candidate.path === inputPath);
            if (existing === undefined) inputs.push({ path: inputPath, bytes: entry.bytes, executable: entry.executable, origin, producer: [], name: sourceId, root: mount.root, relative: sourceRelative });
            continue;
          }
          let committed = false;
          if (sourceFileSet.has(relative)) {
            const committedBytes = execFileSync('git', ['-C', source, 'show', `HEAD:${relative}`], { maxBuffer: 128 * 1024 * 1024 });
            committed = Buffer.compare(entry.bytes, committedBytes) === 0;
          }
          const origin = committed ? { type: 'committed', pick: pick.id, commit: head, blob: blobOf(source, relative) } : { type: 'step', name: generatedOriginStep, kind: rootKind };
          const producerStep = committed ? undefined : [...pickSteps].reverse().find((step) => step.changedPaths?.includes(relative));
          const generatedOrigin = producerStep?.name ?? generatedOriginStep;
          const generated = committed ? { ...entry, origin, producer: ['picks', index] } : { ...entry, origin: { ...origin, name: generatedOrigin }, producer: ['picks', index] };
          files.push(generated);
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
      const producerDescriptor = (file) => {
        let current = node;
        for (let cursor = 0; cursor < file.producer.length; cursor += 2) current = current?.slots?.[file.producer[cursor]]?.[file.producer[cursor + 1]];
        return current?.kind === undefined ? { path: [], kind: rootKind } : { path: file.producer, kind: current.kind };
      };
      const descriptor = (file, role) => { const producer = producerDescriptor(file); return { path: file.path, size: file.bytes.length, sha256: byteDigest(file.bytes), kind: producer.kind, producer, origin: file.origin, role, type: file.type ?? 'file', ...(file.target === undefined ? {} : { target: file.target }), executable: file.executable }; };
      const manifestFiles = files.map((file) => descriptor(file, 'output')).sort(byPath);
      const manifestInputs = inputs.map((file) => descriptor(file, 'input')).sort(byPath);
      const manifestKinds = [...new Set([rootKind, ...manifestFiles.map((file) => file.kind), ...manifestInputs.map((file) => file.kind)])].sort().map((name) => ({ name, version: '2.0.0', digest: digest(`bitspark.repository.v2:${name}`) }));
      const uniqueRequirements = (values) => [...new Map(values.map((value) => [canonicalJson(value), value])).values()].sort((left, right) => { const a = canonicalJson(left); const b = canonicalJson(right); return a < b ? -1 : a > b ? 1 : 0; });
      const manifestRequirements = { facts: uniqueRequirements(requirements.facts), needs: uniqueRequirements(requirements.needs) };
      const unchecked = uniqueRequirements(requirements.unchecked);
      if (unchecked.length > 0) manifestRequirements.unchecked = unchecked;
      const manifest = { form: 'bitspark.bundle-manifest/2', root: textDigest(declarationValue), lockDigest: textDigest(request.lock ?? {}), kinds: manifestKinds, steps: manifestSteps, commands, requirements: manifestRequirements, metadata: { tool: { name: '@bitspark/bitagent-composition', version: PACKAGE.version }, execution: limits }, components, files: manifestFiles, ...(manifestInputs.length ? { inputs: manifestInputs } : {}) };
      const archiveMetadata = { form: 'bitspark.bundle-archive/2', format: 'zip', declaration: 'bundle-declaration.json', manifest: 'bundle-manifest.json', root: manifest.root, lockDigest: manifest.lockDigest, files: manifest.files, ...(manifest.inputs === undefined ? {} : { inputs: manifest.inputs }), ...(manifest.commands === undefined ? {} : { commands: manifest.commands }), ...(manifest.requirements === undefined ? {} : { requirements: manifest.requirements }), ...(manifest.metadata === undefined ? {} : { metadata: manifest.metadata }), steps: manifest.steps, entryPolicy: { payloadPrefix: 'bundle/', ...(manifestInputs.length ? { inputPrefix: 'bundle-inputs/' } : {}), outsideManifest: ['bundle-archive.json', 'bundle-declaration.json', 'bundle-manifest.json'] }, policy: { compression: 'deflate', deterministic: true, sourceDateEpoch: 0 } };
      const zipEntry = (prefix, file) => ({ name: `${prefix}${file.path}`, bytes: file.bytes, executable: file.executable, ...(file.type === 'symlink' ? { type: 'symlink', linkTarget: file.target } : {}) });
      const archiveBytes = writeZip([{ name: 'bundle-archive.json', bytes: Buffer.from(canonicalJson(archiveMetadata)) }, { name: 'bundle-declaration.json', bytes: Buffer.from(declaration) }, { name: 'bundle-manifest.json', bytes: Buffer.from(canonicalJson(manifest)) }, ...[...files].sort(byPath).map((file) => zipEntry('bundle/', file)), ...[...inputs].sort(byPath).map((file) => zipEntry('bundle-inputs/', file))], 0, { compression: 'deflate' });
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
      const lock = pack(repositoryLockKind, [['json', request.lock ?? {}]]);
      const picks = (request.lock?.picks ?? []).map((pick) => pack(repositoryPickKind, [
        ['id', pick.id],
        ['json', pick],
      ]));
      return {
        facts: [['status', 'verified'], ['json', { archivePath, digest: actual, size: bytes.length }]],
        slots: { lock: [lock], picks },
      };
    },
  });
}
