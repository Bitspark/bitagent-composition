import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  canonicalJson,
  bundleManifestForm,
  digestBundleRequest,
  digestLock,
  lockForm,
  machineFactValuesForm,
  parseJson,
  planComposition,
  validateBundleManifest,
  validateBundleRequest,
  validateBundleResult,
  validateCompositionSources,
  validateLock,
  validateRepositoryRole,
  validateRepositoryTargets,
  validateVerifiedBundle,
  targetRequirementsSatisfied,
  verifiedBundleForm,
} from './phase1.mjs';

const ZIP_LOCAL = 0x04034b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_END = 0x06054b50;
const SHA1 = /^[0-9a-f]{40}$/;

export class BundleOperationError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'BundleOperationError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const fail = (code, message, details = undefined) => { throw new BundleOperationError(code, message, details); };
const digestBytes = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const bytesOf = (value) => Buffer.from(canonicalJson(value), 'utf8');
const slash = (value) => value.split(path.sep).join('/').replaceAll('\\', '/');
const asArchivePath = (value) => slash(value).replace(/^\.\//, '');

function safeArchivePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0') || value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) fail('archive_path_invalid', `unsafe archive path ${value}`);
  const parts = value.split('/');
  if (parts.some((part) => part.length === 0 || part === '.' || part === '..')) fail('archive_path_invalid', `unsafe archive path ${value}`);
  return value;
}

function git(root, args, encoding = 'utf8') {
  try {
    return execFileSync('git', ['-C', root, ...args], { encoding, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    const message = error?.stderr?.toString?.().trim() || error?.message || String(error);
    fail('source_invalid', message);
  }
}

function canonicalFolder(root) {
  try { return realpathSync.native(path.resolve(root)); }
  catch { return path.resolve(root); }
}

function gitWorktreeRoot(root) {
  const supplied = canonicalFolder(root);
  const top = canonicalFolder(git(root, ['rev-parse', '--show-toplevel']).trim());
  if (top !== supplied) fail('source_invalid', `source root is not its own Git worktree root: ${root}`);
  return top;
}

function gitHead(root) {
  gitWorktreeRoot(root);
  const head = git(root, ['rev-parse', 'HEAD']).trim();
  if (!SHA1.test(head)) fail('source_invalid', `source at ${root} has no full commit`);
  return head;
}

function gitBlob(root, relative) {
  try {
    return execFileSync('git', ['-C', root, 'cat-file', 'blob', `HEAD:${relative}`], { encoding: 'buffer', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    const message = error?.stderr?.toString?.().trim() || error?.message || String(error);
    fail('source_invalid', `cannot read tracked file ${relative}: ${message}`);
  }
}

function readJsonFile(file) {
  try { return parseJson(readFileSync(file, 'utf8'), file); }
  catch (error) { if (error instanceof BundleOperationError) throw error; fail('schema_invalid', error instanceof Error ? error.message : String(error)); }
}

function validateSourceRoots(request, sources) {
  const lockDigest = digestLock(request.lock);
  if (sources.lockDigest !== lockDigest) fail('identity_mismatch', 'sources lockDigest does not match the request lock');
  const byId = new Map(request.lock.picks.map((pick) => [pick.id, pick]));
  const roots = new Map();
  for (const source of sources.sources) {
    if (!byId.has(source.pickId)) fail('source_selection_invalid', `sources names unknown pick ${source.pickId}`);
    if (roots.has(source.pickId)) fail('source_selection_invalid', `sources names pick ${source.pickId} twice`);
    if (!existsSync(source.root)) fail('source_invalid', `source root does not exist: ${source.root}`);
    const sourceStat = statSync(source.root);
    if (byId.get(source.pickId).source.type === 'git' && !sourceStat.isDirectory()) fail('source_invalid', `Git source root is not a directory: ${source.root}`);
    if (byId.get(source.pickId).source.type === 'artifact' && !sourceStat.isFile()) fail('source_invalid', `artifact source root is not a file: ${source.root}`);
    roots.set(source.pickId, source.root);
  }
  for (const pick of request.lock.picks) if (!roots.has(pick.id)) fail('source_selection_invalid', `sources omit pick ${pick.id}`);
  return { byId, roots };
}

function validateDeclarations(root, pick) {
  const roleFile = path.join(root, 'repository-role.json');
  const targetsFile = path.join(root, '.bitagent', 'targets.json');
  if (!existsSync(roleFile)) fail('declaration_invalid', `pick ${pick.id} has no repository-role.json`, { pickId: pick.id });
  if (!existsSync(targetsFile)) fail('declaration_invalid', `pick ${pick.id} has no .bitagent/targets.json`, { pickId: pick.id });
  const role = validateRepositoryRole(readJsonFile(roleFile));
  const targets = validateRepositoryTargets(readJsonFile(targetsFile));
  // The repository declaration owns a domain role. The lock role is the composition's slot identity, so equal text is
  // neither required nor meaningful for compatibility.
  return { role, targets };
}

function trackedFiles(root, pickId) {
  const staged = git(root, ['ls-files', '--stage', '-z'], 'buffer').toString('utf8');
  const files = [];
  for (const record of staged.split('\0')) {
    if (!record) continue;
    const separator = record.indexOf('\t');
    if (separator < 0) fail('source_invalid', `git listed an invalid path for ${pickId}`);
    const header = record.slice(0, separator).split(' ');
    const mode = header[0];
    const relative = record.slice(separator + 1).replaceAll('\\', '/');
    safeArchivePath(relative);
    if (mode === '160000') fail('source_symlink', `pick ${pickId} contains a submodule ${relative}`);
    const local = path.join(root, ...relative.split('/'));
    let stat;
    try { stat = lstatSync(local); } catch { fail('source_invalid', `tracked file is missing: ${relative}`); }
    if (stat.isSymbolicLink() || !stat.isFile()) fail('source_symlink', `pick ${pickId} contains a non-regular file ${relative}`);
    // Read the committed blob instead of the checkout bytes. This keeps source archives identical when Git presents
    // LF blobs as CRLF working-tree files on Windows.
    const bytes = gitBlob(root, relative);
    files.push({ relative, bytes, executable: mode === '100755' });
  }
  return files;
}

function collectTrackedFiles(root, pickId, rootDirectory, componentRoot = undefined) {
  const prefix = componentRoot ?? `${asArchivePath(rootDirectory)}/components/${pickId}`;
  const files = trackedFiles(root, pickId).map((file) => ({
    ...file,
    name: `${prefix}/${file.relative}`,
    kind: 'source',
    component: pickId,
  }));
  files.sort((left, right) => compareUtf16(left.name, right.name));
  return files;
}

function artifactFiles(root, pick, rootDirectory) {
  if (pick.kind !== 'composition' || pick.child === undefined) fail('source_invalid', `artifact pick ${pick.id} must declare a child composition reference`);
  const bytes = readFileSync(root);
  const actualDigest = digestBytes(bytes);
  if (actualDigest !== pick.source.digest) fail('source_digest_mismatch', `artifact pick ${pick.id} has ${actualDigest}, expected ${pick.source.digest}`);
  const entries = parseZip(bytes);
  const checked = verifyArchiveEntries(entries, { lockDigest: pick.child.lockDigest, manifestDigest: pick.child.manifestDigest });
  if (checked.manifest.compositionId !== pick.child.compositionId) fail('child_identity_mismatch', `artifact pick ${pick.id} has child composition ${checked.manifest.compositionId}, expected ${pick.child.compositionId}`);
  if (checked.manifest.bundleId !== pick.child.bundleId) fail('child_identity_mismatch', `artifact pick ${pick.id} has child bundle ${checked.manifest.bundleId}, expected ${pick.child.bundleId}`);
  if (checked.manifest.entrypoints.length === 0) fail('child_entrypoint_missing', `artifact pick ${pick.id} child declares no entrypoints`);
  const childEntrypoint = checked.manifest.entrypoints.find((entrypoint) => entrypoint.name === pick.child.entrypoint);
  if (!childEntrypoint) fail('child_entrypoint_missing', `artifact pick ${pick.id} child has no entrypoint ${pick.child.entrypoint}`);
  const prefix = `${asArchivePath(rootDirectory)}/components/${pick.id}/bundle`;
  const childRoot = checked.rootDirectory === '' ? prefix : `${prefix}/${checked.rootDirectory}`;
  const files = entries.map((entry) => ({
    name: `${prefix}/${entry.name}`,
    relative: entry.name,
    bytes: entry.bytes,
    executable: entry.executable,
    kind: entry.name.endsWith('/manifest.json') || entry.name.endsWith('/lock.json') ? 'metadata' : 'runtime',
    component: pick.id,
  }));
  const entrypoints = checked.manifest.entrypoints.map((entrypoint) => ({
    name: `${pick.id}/${entrypoint.name}`,
    path: `${prefix}/${entrypoint.path}`,
    component: pick.id,
  }));
  return {
    files,
    entrypoints,
    child: {
      pickId: pick.id,
      root: childRoot,
      compositionId: checked.manifest.compositionId,
      bundleId: checked.manifest.bundleId,
      bundleDigest: actualDigest,
      lockDigest: checked.lockDigest,
      manifestDigest: checked.manifestDigest,
      entrypoint: childEntrypoint.name,
    },
  };
}

function copyTrackedFiles(root, workspace, pickId) {
  for (const file of trackedFiles(root, pickId)) {
    const destination = path.join(workspace, ...file.relative.split('/'));
    mkdirSync(path.dirname(destination), { recursive: true });
    writeFileSync(destination, file.bytes, { flag: 'wx' });
    if (file.executable) chmodSync(destination, 0o755);
  }
}

function compareUtf16(left, right) {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = left.charCodeAt(index) - right.charCodeAt(index);
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
}

function treeDigest(files) {
  const value = files.map((item) => `${item.relative}\0${digestBytes(item.bytes)}\0${item.executable ? '755' : '644'}\n`).join('');
  return digestBytes(Buffer.from(value, 'utf8'));
}

function toolInfo() {
  const packageFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
  let version = '0.1.0';
  try { version = JSON.parse(readFileSync(packageFile, 'utf8')).version || version; } catch { /* package metadata is optional when installed */ }
  let commit = process.env.BITAGENT_TOOL_COMMIT;
  if (!commit) {
    try { commit = git(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), ['rev-parse', 'HEAD']).trim(); } catch { commit = '0000000000000000000000000000000000000000'; }
  }
  if (!SHA1.test(commit)) commit = '0000000000000000000000000000000000000000';
  return { repository: 'Bitspark/bitagent-composition', commit, version };
}

function machineFacts() {
  const facts = { os: process.platform, architecture: process.arch, node: process.versions.node, executor: process.env.BITAGENT_EXECUTOR ?? 'local' };
  try { facts.git = git(process.cwd(), ['--version']).trim().replace(/^git version\s+/i, ''); } catch { /* git is required for compose sources, but the fact is optional */ }
  try { const npm = commandExecutable(['npm', '--version']); facts.npm = execFileSync(npm.file, npm.args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch { /* npm is not required for source-only materialization */ }
  return { form: machineFactValuesForm, facts };
}

const EXECUTABLE_PICK_KINDS = new Set(['implementation', 'harness', 'runner', 'runtime', 'tool']);

function safeWorkspacePath(workspace, relative, field = 'path') {
  const normalized = relative.replaceAll('\\', '/');
  const candidate = path.resolve(workspace, ...normalized.split('/'));
  const lexical = path.relative(workspace, candidate);
  if (lexical !== '' && (lexical.startsWith(`..${path.sep}`) || path.isAbsolute(lexical))) fail('runtime_output_invalid', `${field} escapes the build workspace`);
  return candidate;
}

function commandForTarget(target, targetName) {
  if (!target.commands) return undefined;
  const candidates = [process.platform, process.platform === 'win32' ? 'windows' : undefined, process.platform === 'darwin' ? 'macos' : undefined, process.platform === 'linux' ? 'linux' : undefined, process.platform === 'win32' ? undefined : 'posix', 'any'].filter(Boolean);
  for (const candidate of candidates) if (target.commands[candidate] !== undefined) return target.commands[candidate];
  fail('build_target_unavailable', `target ${targetName} has no command for ${process.platform}`);
}

function lifecycleEnvironment(request) {
  const environment = { ...process.env, ...(request.execution?.environment ?? {}) };
  if (request.execution?.network === 'off') {
    // npm honours this switch before it resolves a package. Other tools remain
    // subject to the execution policy supplied by the runner.
    environment.npm_config_offline = 'true';
    environment.npm_config_audit = 'false';
    environment.npm_config_fund = 'false';
  }
  return environment;
}

function quoteWindowsArgument(value) {
  const text = String(value);
  if (text !== '' && !/[\s"]/u.test(text)) return text;
  return `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1')}"`;
}

function windowsCommandLine(argv) {
  return argv.map((value) => quoteWindowsArgument(value)).join(' ');
}

function commandExecutable(argv) {
  if (process.platform !== 'win32') return { file: argv[0], args: argv.slice(1) };
  const command = String(argv[0]);
  const extensions = path.extname(command) ? [''] : ['.com', '.exe', '.bat', '.cmd', ''];
  const candidates = [];
  if (path.isAbsolute(command) || command.includes('\\') || command.includes('/')) {
    for (const extension of extensions) candidates.push(`${command}${extension}`);
  } else {
    const pathValue = process.env.Path ?? process.env.PATH ?? '';
    for (const directory of pathValue.split(path.delimiter).filter(Boolean)) for (const extension of extensions) candidates.push(path.join(directory, `${command}${extension}`));
  }
  const executable = candidates.find((candidate) => existsSync(candidate));
  if (!executable) fail('build_command_unavailable', `command ${command} was not found on PATH`);
  const extension = path.extname(executable).toLowerCase();
  if (extension === '.cmd' || extension === '.bat') return { file: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', windowsCommandLine([executable, ...argv.slice(1)])] };
  return { file: executable, args: argv.slice(1) };
}

function runTargetCommand({ pickId, targetName, target, command, workspace, request, facts }) {
  if (!targetRequirementsSatisfied(target, facts)) fail('build_requirements_unsatisfied', `target ${targetName} requirements are not satisfied on this machine`, { pickId, target: targetName });
  if (target.argsRequired === true) fail('build_target_args_required', `target ${targetName} requires caller arguments that the bundle request does not declare`, { pickId, target: targetName });
  const executable = commandExecutable(command);
  const started = Date.now();
  const result = spawnSync(executable.file, executable.args, {
    cwd: workspace,
    env: lifecycleEnvironment(request),
    encoding: 'utf8',
    timeout: request.execution?.timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
  const stdout = Buffer.from(result.stdout ?? '');
  const stderr = Buffer.from(result.stderr ?? '');
  const durationMs = Date.now() - started;
  const status = result.error || result.status !== 0 ? 'failed' : 'passed';
  const exitCode = result.status === null || result.status === undefined ? 1 : result.status;
  return {
    status,
    operation: `${targetName}: ${command.join(' ')}`,
    exitCode,
    stdout,
    stderr,
    durationMs,
    error: result.error,
    targetPurpose: target.purpose,
    pickId,
  };
}

function lifecycleStep(steps, operation) {
  if (steps.length === 0) return undefined;
  const failed = steps.find((step) => step.status === 'failed');
  return {
    status: failed ? 'failed' : 'passed',
    operation,
    ...(failed ? { exitCode: failed.exitCode } : {}),
    stdoutDigest: digestBytes(Buffer.concat(steps.map((step) => step.stdout))),
    stderrDigest: digestBytes(Buffer.concat(steps.map((step) => step.stderr))),
    durationMs: steps.reduce((total, step) => total + step.durationMs, 0),
  };
}

function runTarget({ pickId, targets, targetName, workspace, request, facts, state, allowTestFailure }) {
  const target = targets.targets[targetName];
  if (target === undefined) fail('build_target_missing', `pick ${pickId} declares no target ${targetName}`, { pickId, target: targetName });
  if (state.stack.has(targetName)) fail('build_target_cycle', `target ${targetName} has a child cycle`, { pickId, target: targetName });
  if (state.executed.has(targetName)) return [];
  state.stack.add(targetName);
  const steps = [];
  for (const child of target.children ?? []) {
    const childTarget = targets.targets[child];
    if (childTarget === undefined) fail('build_target_missing', `target ${targetName} names unknown child ${child}`, { pickId, target: targetName });
    if (child === 'install' && request.build?.installDependencies !== true) {
      state.executed.add(child);
      continue;
    }
    const childSteps = runTarget({ pickId, targets, targetName: child, workspace, request, facts, state, allowTestFailure });
    steps.push(...childSteps);
    if (childSteps.some((step) => step.status === 'failed')) {
      state.stack.delete(targetName);
      state.executed.add(targetName);
      return steps;
    }
  }
  if (target.commands) {
    const command = commandForTarget(target, targetName);
    const step = runTargetCommand({ pickId, targetName, target, command, workspace, request, facts });
    steps.push(step);
    if (step.status === 'failed' && (target.purpose !== 'test' || !allowTestFailure)) {
      const detail = step.error?.message ?? `exit code ${step.exitCode}`;
      fail(target.purpose === 'test' ? 'build_test_failed' : 'build_command_failed', `target ${targetName} for pick ${pickId} failed: ${detail}`, { pickId, target: targetName, exitCode: step.exitCode });
    }
  }
  state.stack.delete(targetName);
  state.executed.add(targetName);
  return steps;
}

function lifecycleForPick({ pick, targets, workspace, request, facts }) {
  const state = { executed: new Set(), stack: new Set() };
  const buildSteps = [];
  const testSteps = [];
  if (request.build?.installDependencies === true) {
    if (targets.targets.install === undefined) fail('build_target_missing', `pick ${pick.id} has no install target`, { pickId: pick.id, target: 'install' });
    buildSteps.push(...runTarget({ pickId: pick.id, targets, targetName: 'install', workspace, request, facts, state, allowTestFailure: false }));
  }
  const profileName = pick.buildProfile;
  const profile = profileName === undefined ? undefined : targets.targets[profileName];
  if (profileName !== undefined && profile === undefined) fail('build_target_missing', `pick ${pick.id} declares unknown buildProfile ${profileName}`, { pickId: pick.id, target: profileName });
  if (profileName !== undefined && profile?.purpose !== 'test' && request.output.mode !== 'source') {
    buildSteps.push(...runTarget({ pickId: pick.id, targets, targetName: profileName, workspace, request, facts, state, allowTestFailure: false }));
  }
  if (request.build?.runTests === true) {
    const testName = profile?.purpose === 'test' ? profileName : (targets.targets.test === undefined ? undefined : 'test');
    if (testName === undefined) fail('build_target_missing', `pick ${pick.id} has no test target`, { pickId: pick.id, target: 'test' });
    testSteps.push(...runTarget({ pickId: pick.id, targets, targetName: testName, workspace, request, facts, state, allowTestFailure: request.build?.failOnTestFailure !== true }));
  }
  return { build: lifecycleStep(buildSteps, 'build'), tests: lifecycleStep(testSteps, 'test') };
}

function collectOutputFiles(workspace, selectedPath, output, archiveRoot, pickId, executablePaths = new Set()) {
  const root = safeWorkspacePath(workspace, selectedPath, `pick ${pickId} output ${output.name}`);
  if (!existsSync(root)) {
    if (output.required === false) return { files: [], evidence: [] };
    fail('runtime_output_missing', `required output ${output.name} is missing for pick ${pickId}`, { pickId, output: output.name, path: selectedPath });
  }
  const files = [];
  const evidence = [];
  const entrypoints = [];
  const workspaceReal = canonicalFolder(workspace);
  const visit = (candidate, relativeToWorkspace, relativeToSelection, ancestors = new Set()) => {
    let stat;
    try { stat = lstatSync(candidate); } catch { fail('runtime_output_invalid', `output ${output.name} disappeared while composing`, { pickId, output: output.name }); }
    if (stat.isSymbolicLink()) {
      let resolved;
      try { resolved = canonicalFolder(realpathSync(candidate)); } catch { fail('runtime_symlink', `runtime output ${output.name} contains an unresolved symbolic link`, { pickId, output: output.name, path: relativeToWorkspace }); }
      const resolvedRelative = path.relative(workspaceReal, resolved);
      if (resolvedRelative === '' || resolvedRelative.startsWith(`..${path.sep}`) || path.isAbsolute(resolvedRelative)) fail('runtime_symlink', `runtime output ${output.name} links outside the build workspace`, { pickId, output: output.name, path: relativeToWorkspace });
      if (ancestors.has(resolved)) fail('runtime_symlink', `runtime output ${output.name} contains a symbolic-link cycle`, { pickId, output: output.name, path: relativeToWorkspace });
      visit(resolved, relativeToWorkspace, relativeToSelection, ancestors);
      return;
    }
    if (stat.isDirectory()) {
      const real = canonicalFolder(candidate);
      const nextAncestors = new Set([...ancestors, real]);
      for (const child of readdirSync(candidate).sort(compareUtf16)) visit(path.join(candidate, child), `${relativeToWorkspace}/${child}`.replace(/^\//, ''), `${relativeToSelection}/${child}`.replace(/^\//, ''), nextAncestors);
      return;
    }
    if (!stat.isFile()) fail('runtime_output_invalid', `runtime output ${output.name} contains a non-regular file`, { pickId, output: output.name, path: relativeToWorkspace });
    const bytes = readFileSync(candidate);
    const name = `${archiveRoot}/${relativeToWorkspace}`;
    if (files.some((file) => file.name === name)) fail('runtime_output_collision', `runtime outputs for pick ${pickId} overlap at ${name}`, { pickId, path: name });
    files.push({ name, relative: relativeToWorkspace, bytes, executable: (stat.mode & 0o111) !== 0 || executablePaths.has(relativeToWorkspace), kind: 'runtime', component: pickId, outputName: output.name });
    evidence.push({ name: `${output.name}/${relativeToSelection.replace(/^\.\//, '')}`, path: name, sha256: digestBytes(bytes), bytes: bytes.length, present: true });
    if (relativeToSelection === '.') entrypoints.push({ name: output.name, path: name, component: pickId });
  };
  const relative = slash(path.relative(workspace, root)) || '.';
  visit(root, relative === '.' ? '' : relative, '.');
  if (output.required !== false && files.length === 0) fail('runtime_output_missing', `required output ${output.name} is empty for pick ${pickId}`, { pickId, output: output.name, path: selectedPath });
  return { files, evidence, entrypoints };
}

function runtimeFilesForPick(workspace, pick, rootDirectory, mode, executablePaths = new Set()) {
  const selections = (pick.outputs ?? []).filter((output) => output.kind === undefined || output.kind === 'runtime');
  if (selections.length === 0) {
    if (EXECUTABLE_PICK_KINDS.has(pick.kind)) fail('runtime_output_missing', `runtime pick ${pick.id} declares no runtime output`, { pickId: pick.id });
    return { files: [], evidence: [], entrypoints: [], roots: [] };
  }
  const componentRoot = `${asArchivePath(rootDirectory)}/components/${pick.id}`;
  const archiveRoot = mode === 'runtime' ? componentRoot : `${componentRoot}/runtime`;
  const files = [];
  const evidence = [];
  const entrypoints = [];
  for (const output of selections) {
    const collected = collectOutputFiles(workspace, output.path, output, archiveRoot, pick.id, executablePaths);
    files.push(...collected.files);
    evidence.push(...collected.evidence);
    entrypoints.push(...collected.entrypoints);
  }
  return { files: files.sort((left, right) => compareUtf16(left.name, right.name)), evidence, entrypoints, roots: [archiveRoot] };
}

function buildWorkspaceParent(request) {
  const requested = request.execution?.workDirectory;
  if (requested === undefined) return os.tmpdir();
  const parent = path.resolve(requested);
  mkdirSync(parent, { recursive: true });
  return parent;
}

function prepareBuildWorkspace(root, pick, request) {
  const workspace = mkdtempSync(path.join(buildWorkspaceParent(request), `bitagent-compose-${pick.id}-`));
  copyTrackedFiles(root, workspace, pick.id);
  return workspace;
}

function componentResult(pick, files, lifecycle = {}, outputEvidence = []) {
  return {
    pickId: pick.id,
    role: pick.role,
    source: {
      ...(pick.source.repository ? { repository: pick.source.repository } : {}),
      ...(pick.source.commit ? { commit: pick.source.commit } : {}),
      ...(pick.source.treeDigest ? { treeDigest: pick.source.treeDigest } : {}),
      ...(pick.source.digest ? { artifactDigest: pick.source.digest } : {}),
    },
    ...(pick.child ? { child: pick.child } : {}),
    status: 'succeeded',
    ...(lifecycle.build ? { build: lifecycle.build } : {}),
    ...(lifecycle.tests ? { tests: lifecycle.tests } : {}),
    outputs: [...outputEvidence, ...files.filter((file) => file.component === pick.id && file.outputName === undefined).map((file) => ({ name: file.relative, path: file.name, sha256: digestBytes(file.bytes), bytes: file.bytes.length, present: true }))],
  };
}

function dosDateTime(epoch) {
  const date = new Date(Math.max(315532800, Number.isFinite(epoch) ? epoch : 0) * 1000);
  const year = Math.min(2107, Math.max(1980, date.getUTCFullYear()));
  return { time: (date.getUTCSeconds() >> 1) | (date.getUTCMinutes() << 5) | (date.getUTCHours() << 11), date: date.getUTCDate() | ((date.getUTCMonth() + 1) << 5) | ((year - 1980) << 9) };
}

let crcTable;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = Array.from({ length: 256 }, (_, value) => { let crc = value; for (let bit = 0; bit < 8; bit += 1) crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1); return crc >>> 0; });
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export function writeZip(entries, sourceDateEpoch = 0) {
  const ordered = [...entries].sort((left, right) => compareUtf16(left.name, right.name));
  const date = dosDateTime(sourceDateEpoch);
  const local = [];
  const central = [];
  let offset = 0;
  for (const entry of ordered) {
    safeArchivePath(entry.name);
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(entry.bytes);
    const crc = crc32(data);
    const header = Buffer.alloc(30 + name.length);
    header.writeUInt32LE(ZIP_LOCAL, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6); header.writeUInt16LE(0, 8); header.writeUInt16LE(date.time, 10); header.writeUInt16LE(date.date, 12); header.writeUInt32LE(crc, 14); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(name.length, 26); header.writeUInt16LE(0, 28); name.copy(header, 30);
    local.push(header, data);
    const centralHeader = Buffer.alloc(46 + name.length);
    centralHeader.writeUInt32LE(ZIP_CENTRAL, 0); centralHeader.writeUInt16LE(20, 4); centralHeader.writeUInt16LE(20, 6); centralHeader.writeUInt16LE(0x800, 8); centralHeader.writeUInt16LE(0, 10); centralHeader.writeUInt16LE(date.time, 12); centralHeader.writeUInt16LE(date.date, 14); centralHeader.writeUInt32LE(crc, 16); centralHeader.writeUInt32LE(data.length, 20); centralHeader.writeUInt32LE(data.length, 24); centralHeader.writeUInt16LE(name.length, 28); centralHeader.writeUInt16LE(0, 30); centralHeader.writeUInt16LE(0, 32); centralHeader.writeUInt16LE(0, 34); centralHeader.writeUInt16LE(0, 36); centralHeader.writeUInt32LE(((entry.executable ? 0o100755 : 0o100644) << 16) >>> 0, 38); centralHeader.writeUInt32LE(offset, 42); name.copy(centralHeader, 46);
    central.push(centralHeader);
    offset += header.length + data.length;
  }
  const centralBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(ZIP_END, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6); end.writeUInt16LE(ordered.length, 8); end.writeUInt16LE(ordered.length, 10); end.writeUInt32LE(centralBytes.length, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(0, 20);
  return Buffer.concat([...local, centralBytes, end]);
}

export function parseZip(bytes) {
  let endOffset = -1;
  for (let index = bytes.length - 22; index >= 0; index -= 1) if (bytes.readUInt32LE(index) === ZIP_END) { endOffset = index; break; }
  if (endOffset < 0) fail('archive_invalid', 'archive has no end record');
  const count = bytes.readUInt16LE(endOffset + 10);
  const centralSize = bytes.readUInt32LE(endOffset + 12);
  const centralOffset = bytes.readUInt32LE(endOffset + 16);
  if (centralOffset + centralSize > bytes.length) fail('archive_invalid', 'archive central directory is outside the file');
  const entries = [];
  let cursor = centralOffset;
  for (let index = 0; index < count; index += 1) {
    if (bytes.readUInt32LE(cursor) !== ZIP_CENTRAL) fail('archive_invalid', 'archive central directory is malformed');
    const flags = bytes.readUInt16LE(cursor + 8); const method = bytes.readUInt16LE(cursor + 10); const crc = bytes.readUInt32LE(cursor + 16); const compressedSize = bytes.readUInt32LE(cursor + 20); const size = bytes.readUInt32LE(cursor + 24); const nameLength = bytes.readUInt16LE(cursor + 28); const extraLength = bytes.readUInt16LE(cursor + 30); const commentLength = bytes.readUInt16LE(cursor + 32); const diskNumberStart = bytes.readUInt16LE(cursor + 34); const internalAttributes = bytes.readUInt16LE(cursor + 36); const externalAttributes = bytes.readUInt32LE(cursor + 38); const localOffset = bytes.readUInt32LE(cursor + 42);
    const name = bytes.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    safeArchivePath(name);
    if (flags & 1 || method !== 0 || compressedSize !== size) fail('archive_invalid', `archive entry ${name} is compressed or encrypted`);
    if (bytes.readUInt32LE(localOffset) !== ZIP_LOCAL) fail('archive_invalid', `archive entry ${name} has no local header`);
    const localVersion = bytes.readUInt16LE(localOffset + 4);
    const localFlags = bytes.readUInt16LE(localOffset + 6);
    const localMethod = bytes.readUInt16LE(localOffset + 8);
    const localTime = bytes.readUInt16LE(localOffset + 10);
    const localDate = bytes.readUInt16LE(localOffset + 12);
    const localCrc = bytes.readUInt32LE(localOffset + 14);
    const localCompressedSize = bytes.readUInt32LE(localOffset + 18);
    const localSize = bytes.readUInt32LE(localOffset + 22);
    const localNameLength = bytes.readUInt16LE(localOffset + 26);
    const localExtraLength = bytes.readUInt16LE(localOffset + 28);
    const localName = bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength).toString('utf8');
    const centralVersionMade = bytes.readUInt16LE(cursor + 4);
    const centralVersionNeeded = bytes.readUInt16LE(cursor + 6);
    if (localVersion !== 20 || centralVersionMade !== 20 || centralVersionNeeded !== 20 || localFlags !== 0x800 || flags !== 0x800 || localMethod !== method || method !== 0 || localTime !== bytes.readUInt16LE(cursor + 12) || localDate !== bytes.readUInt16LE(cursor + 14) || localCrc !== crc || localCompressedSize !== compressedSize || localSize !== size || localName !== name || localExtraLength !== 0 || extraLength !== 0 || commentLength !== 0 || diskNumberStart !== 0 || internalAttributes !== 0) fail('archive_invalid', `archive entry ${name} is not in the canonical ZIP form`);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    const data = bytes.subarray(dataOffset, dataOffset + size);
    if (data.length !== size || crc32(data) !== crc) fail('archive_invalid', `archive entry ${name} failed its CRC`);
    entries.push({ name, bytes: Buffer.from(data), executable: ((externalAttributes >>> 16) & 0o111) !== 0 });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  if (centralOffset + centralSize !== endOffset || endOffset + 22 !== bytes.length || bytes.readUInt16LE(endOffset + 4) !== 0 || bytes.readUInt16LE(endOffset + 6) !== 0 || bytes.readUInt16LE(endOffset + 8) !== count || bytes.readUInt16LE(endOffset + 20) !== 0) fail('archive_invalid', 'archive has non-canonical trailing or end-record bytes');
  if (new Set(entries.map((entry) => entry.name)).size !== entries.length) fail('archive_invalid', 'archive contains duplicate entries');
  return entries;
}

function verifyArchiveEntries(entries, expected = {}) {
  const expectedRootDirectory = expected.rootDirectory === undefined ? undefined : asArchivePath(expected.rootDirectory);
  const manifestEntries = entries.filter((entry) => entry.name === 'manifest.json' || entry.name.endsWith('/manifest.json'));
  const rootManifests = manifestEntries.filter((entry) => {
    const rootDirectory = entry.name === 'manifest.json' ? '' : entry.name.slice(0, -'/manifest.json'.length);
    if (expectedRootDirectory !== undefined && rootDirectory !== expectedRootDirectory) return false;
    const lockName = rootDirectory ? `${rootDirectory}/lock.json` : 'lock.json';
    const lockEntry = entries.find((candidate) => candidate.name === lockName);
    if (!lockEntry) return false;
    const manifest = parseJson(entry.bytes.toString('utf8'), 'archive manifest candidate');
    const lock = parseJson(lockEntry.bytes.toString('utf8'), 'archive lock candidate');
    return manifest.form === bundleManifestForm && lock.form === lockForm;
  });
  if (expectedRootDirectory === undefined && rootManifests.length > 1) {
    const depth = (entry) => (entry.name === 'manifest.json' ? 0 : entry.name.split('/').length);
    const shortest = Math.min(...rootManifests.map(depth));
    rootManifests.splice(0, rootManifests.length, ...rootManifests.filter((entry) => depth(entry) === shortest));
  }
  if (rootManifests.length !== 1) fail('archive_invalid', 'archive must contain one root manifest.json beside lock.json');
  const manifestEntry = rootManifests[0];
  const rootDirectory = manifestEntry.name === 'manifest.json' ? '' : manifestEntry.name.slice(0, -'/manifest.json'.length);
  const manifest = validateBundleManifest(parseJson(manifestEntry.bytes.toString('utf8'), 'archive manifest'));
  const manifestDigest = digestBytes(bytesOf(manifest));
  const lockName = rootDirectory ? `${rootDirectory}/lock.json` : 'lock.json';
  const lockEntry = entries.find((entry) => entry.name === lockName);
  if (!lockEntry) fail('archive_invalid', 'archive has no lock.json');
  const lock = validateLock(parseJson(lockEntry.bytes.toString('utf8'), 'archive lock'));
  const lockDigest = digestLock(lock);
  if (manifest.lockDigest !== lockDigest) fail('archive_invalid', 'manifest lockDigest does not match lock.json');
  if (expected.lockDigest && expected.lockDigest !== lockDigest) fail('archive_digest_mismatch', 'archive lock digest differs from expectedLockDigest');
  if (expected.manifestDigest && expected.manifestDigest !== manifestDigest) fail('archive_digest_mismatch', 'archive manifest digest differs from expected digest');
  const declared = new Map(manifest.files.map((file) => [file.path, file]));
  if (!declared.has(lockName)) fail('archive_invalid', 'manifest does not name lock.json');
  for (const entry of entries) {
    if (entry.name === manifestEntry.name) continue;
    const file = declared.get(entry.name);
    if (!file) fail('archive_invalid', `archive contains an undeclared file ${entry.name}`);
    if (file.size !== entry.bytes.length || file.sha256 !== digestBytes(entry.bytes)) fail('archive_invalid', `archive file does not match manifest ${entry.name}`);
  }
  for (const file of manifest.files) if (!entries.some((entry) => entry.name === file.path)) fail('archive_invalid', `manifest file is missing from archive ${file.path}`);
  for (const entrypoint of manifest.entrypoints) if (!entries.some((entry) => entry.name === entrypoint.path)) fail('archive_invalid', `entrypoint is missing from archive ${entrypoint.path}`);
  const childRecords = manifest.children ?? [];
  for (const child of childRecords) {
    const childRoot = asArchivePath(child.root);
    const childManifestName = `${childRoot}/manifest.json`;
    const childLockName = `${childRoot}/lock.json`;
    const childManifestEntry = entries.find((entry) => entry.name === childManifestName);
    const childLockEntry = entries.find((entry) => entry.name === childLockName);
    if (!childManifestEntry || !childLockEntry) fail('archive_invalid', `child ${child.pickId} has no manifest.json and lock.json at ${childRoot}`);
    const childManifest = validateBundleManifest(parseJson(childManifestEntry.bytes.toString('utf8'), `child ${child.pickId} manifest`));
    const childLock = validateLock(parseJson(childLockEntry.bytes.toString('utf8'), `child ${child.pickId} lock`));
    const childManifestDigest = digestBytes(childManifestEntry.bytes);
    const childLockDigest = digestLock(childLock);
    if (childManifest.lockDigest !== childLockDigest || childLockDigest !== child.lockDigest) fail('archive_invalid', `child ${child.pickId} lock identity does not match the parent manifest`);
    if (childManifestDigest !== child.manifestDigest || childManifest.bundleId !== child.bundleId || childManifest.compositionId !== child.compositionId) fail('archive_invalid', `child ${child.pickId} bundle identity does not match the parent manifest`);
    const childBase = archiveBaseFromManifestName(childManifestName, childManifest);
    for (const file of childManifest.files) {
      const childPath = childBase ? `${childBase}/${file.path}` : file.path;
      const entry = entries.find((candidate) => candidate.name === childPath);
      if (!entry || entry.bytes.length !== file.size || digestBytes(entry.bytes) !== file.sha256) fail('archive_invalid', `child ${child.pickId} file does not match its manifest ${file.path}`);
    }
    const entrypoint = childManifest.entrypoints.find((candidate) => candidate.name === child.entrypoint);
    if (!entrypoint) fail('archive_invalid', `child ${child.pickId} has no entrypoint ${child.entrypoint}`);
    const entrypointPath = childBase ? `${childBase}/${entrypoint.path}` : entrypoint.path;
    if (!entries.some((entry) => entry.name === entrypointPath)) fail('archive_invalid', `child ${child.pickId} entrypoint is missing from archive ${entrypointPath}`);
  }
  return { manifest, lock, manifestEntry, lockEntry, rootDirectory, manifestDigest, lockDigest };
}

function archiveBaseFromManifestName(manifestName, manifest) {
  const directory = manifestName === 'manifest.json' ? [] : manifestName.slice(0, -'/manifest.json'.length).split('/');
  const lockRecords = manifest.files.filter((file) => file.path === 'lock.json' || file.path.endsWith('/lock.json'));
  const lockRecord = lockRecords
    .map((file) => ({ file, directory: file.path === 'lock.json' ? [] : file.path.slice(0, -'/lock.json'.length).split('/') }))
    .filter((candidate) => candidate.directory.length <= directory.length && candidate.directory.every((part, index) => directory[directory.length - candidate.directory.length + index] === part))
    .sort((left, right) => right.directory.length - left.directory.length)[0]?.file;
  const depth = lockRecord === undefined ? (directory.length === 0 ? 0 : 1) : lockRecord.path.split('/').length - 1;
  if (depth > directory.length) fail('archive_invalid', `manifest lock path does not fit its archive root: ${manifestName}`);
  return directory.slice(0, directory.length - depth).join('/');
}

function extractEntries(entries, into) {
  mkdirSync(into, { recursive: true });
  if (readdirSync(into).length !== 0) fail('archive_invalid', `extraction folder is not empty: ${into}`);
  for (const entry of entries) {
    const destination = path.resolve(into, ...entry.name.split('/'));
    const relative = path.relative(into, destination);
    if (relative === '' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) fail('archive_path_invalid', `archive entry escapes extraction folder: ${entry.name}`);
    mkdirSync(path.dirname(destination), { recursive: true });
    writeFileSync(destination, entry.bytes, { flag: 'wx' });
    if (entry.executable) chmodSync(destination, 0o755);
  }
}

export function verifyArchiveFile({ archivePath, into, expectedBundleDigest, expectedLockDigest, expectedManifestDigest, expectedRootDirectory, maxArchiveBytes } = {}) {
  const archive = path.resolve(archivePath);
  const bytes = readFileSync(archive);
  if (maxArchiveBytes !== undefined && bytes.length > maxArchiveBytes) fail('archive_invalid', `archive exceeds ${maxArchiveBytes} bytes`);
  if (expectedBundleDigest && digestBytes(bytes) !== expectedBundleDigest) fail('bundle_digest_mismatch', 'archive digest differs from expected bundle digest');
  const entries = parseZip(bytes);
  const checked = verifyArchiveEntries(entries, { lockDigest: expectedLockDigest, manifestDigest: expectedManifestDigest, rootDirectory: expectedRootDirectory });
  const destination = path.resolve(into);
  if (existsSync(destination) && (!statSync(destination).isDirectory() || readdirSync(destination).length !== 0)) fail('archive_invalid', `extraction folder is not empty: ${destination}`);
  extractEntries(entries, destination);
  const proof = validateVerifiedBundle({ form: verifiedBundleForm, bundleId: checked.manifest.bundleId, bundleDigest: digestBytes(bytes), lockDigest: checked.lockDigest, manifestDigest: checked.manifestDigest, entrypoints: checked.manifest.entrypoints, ...(checked.manifest.children ? { children: checked.manifest.children } : {}) });
  return { proof, manifest: checked.manifest, lock: checked.lock, archivePath: archive, into: destination, bytes: bytes.length };
}

function materializedManifest(root, manifestPath, label) {
  const manifestBytes = readFileSync(manifestPath);
  const manifest = validateBundleManifest(parseJson(manifestBytes.toString('utf8'), `${label} manifest`));
  const lockPath = path.join(path.dirname(manifestPath), 'lock.json');
  const lock = validateLock(parseJson(readFileSync(lockPath, 'utf8'), `${label} lock`));
  const lockDigest = digestLock(lock);
  if (manifest.lockDigest !== lockDigest) fail('archive_invalid', `${label} manifest lockDigest does not match lock.json`);
  const relativeManifest = slash(path.relative(root, manifestPath));
  const archiveBaseRelative = archiveBaseFromManifestName(relativeManifest, manifest);
  const archiveBase = archiveBaseRelative === '' ? root : path.join(root, ...archiveBaseRelative.split('/'));
  for (const file of manifest.files) {
    const candidate = path.resolve(archiveBase, ...file.path.split('/'));
    const relative = path.relative(root, candidate);
    if (relative === '' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) fail('archive_path_invalid', `${label} file escapes the materialized bundle: ${file.path}`);
    const bytes = readFileSync(candidate);
    if (bytes.length !== file.size || digestBytes(bytes) !== file.sha256) fail('archive_invalid', `${label} file does not match its manifest ${file.path}`);
  }
  return { manifest, lock, manifestBytes, manifestDigest: digestBytes(manifestBytes), lockDigest, archiveBase };
}

function findMaterializedRoot(root) {
  const found = [];
  const visit = (directory) => {
    for (const name of readdirSync(directory)) {
      const candidate = path.join(directory, name);
      const item = lstatSync(candidate);
      if (item.isSymbolicLink()) fail('archive_path_invalid', `materialized bundle contains a symbolic link: ${candidate}`);
      if (item.isDirectory()) visit(candidate);
      else if (item.isFile() && name === 'manifest.json' && existsSync(path.join(directory, 'lock.json'))) found.push(candidate);
    }
  };
  visit(root);
  if (found.length === 0) fail('archive_invalid', 'materialized bundle has no manifest.json beside lock.json');
  found.sort((left, right) => path.relative(root, left).split(path.sep).length - path.relative(root, right).split(path.sep).length);
  return found[0];
}

/** Verifies an already extracted bundle and resolves a direct or nested child entrypoint. */
export function verifyMaterializedBundle({ root, request, bundleDigest } = {}) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || !existsSync(root) || !statSync(root).isDirectory()) fail('archive_invalid', 'materialized bundle root must be an absolute directory');
  const extractionRoot = path.resolve(root);
  let manifestPath = findMaterializedRoot(extractionRoot);
  let checked = materializedManifest(extractionRoot, manifestPath, 'root bundle');
  let identity = {
    bundleId: checked.manifest.bundleId,
    bundleDigest: bundleDigest ?? fail('bundle_digest_missing', 'materialized root verification requires the sealed bundle digest'),
    lockDigest: checked.lockDigest,
    manifestDigest: checked.manifestDigest,
  };
  let entrypoints = checked.manifest.entrypoints;
  const childPath = request?.child;
  let resolvedBundleDigest = bundleDigest;
  if (childPath !== undefined) {
    if (typeof childPath !== 'string' || childPath.trim() === '' || childPath.includes('\\') || childPath.split('/').some((part) => part === '' || part === '.' || part === '..')) fail('child_path_invalid', 'child must be a slash-separated child pick path');
    let current = checked;
    for (const segment of childPath.split('/')) {
      const child = (current.manifest.children ?? []).find((candidate) => candidate.pickId === segment);
      if (!child) fail('child_missing', `materialized bundle has no child ${segment}`);
      resolvedBundleDigest = child.bundleDigest;
      manifestPath = path.resolve(current.archiveBase, ...child.root.split('/'), 'manifest.json');
      current = materializedManifest(extractionRoot, manifestPath, `child ${segment}`);
      if (current.manifest.compositionId !== child.compositionId || current.manifest.bundleId !== child.bundleId || current.manifestDigest !== child.manifestDigest || current.lockDigest !== child.lockDigest) fail('child_identity_mismatch', `materialized child ${segment} identity does not match its parent declaration`);
    }
    checked = current;
    identity = { bundleId: checked.manifest.bundleId, bundleDigest: resolvedBundleDigest ?? fail('bundle_digest_missing', 'materialized child verification has no sealed bundle digest'), lockDigest: checked.lockDigest, manifestDigest: checked.manifestDigest };
    entrypoints = checked.manifest.entrypoints;
  }
  const resolvedEntrypoints = entrypoints.map((entrypoint) => {
    const archiveBase = checked.archiveBase;
    const absolute = path.resolve(archiveBase, ...entrypoint.path.split('/'));
    const relative = path.relative(extractionRoot, absolute);
    if (relative === '' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) fail('archive_path_invalid', `entrypoint escapes the materialized bundle: ${entrypoint.path}`);
    if (!existsSync(absolute) || !statSync(absolute).isFile()) fail('archive_invalid', `entrypoint is missing from the materialized bundle: ${entrypoint.path}`);
    return { ...entrypoint, path: slash(relative) };
  });
  return validateVerifiedBundle({ form: verifiedBundleForm, ...identity, entrypoints: resolvedEntrypoints, ...(checked.manifest.children ? { children: checked.manifest.children } : {}) });
}

function archiveOutputPath(request, outDirectory) {
  const outputDirectory = path.resolve(outDirectory ?? path.dirname(request.output.archivePath));
  return path.isAbsolute(request.output.archivePath) ? request.output.archivePath : path.resolve(outputDirectory, request.output.archivePath);
}

function resultOutputPath(archivePath) {
  return archivePath.replace(/\.zip$/i, '.result.json');
}

function failedBundleResult(request, requestDigest, lockDigest, startedAt, error) {
  const finishedAt = new Date().toISOString();
  const diagnostic = {
    code: String(error?.code ?? 'compose_failed'),
    message: error instanceof Error ? error.message : String(error),
  };
  return validateBundleResult({
    form: 'bitagent.composition.bundle-result/1',
    resultId: `${request.lock.compositionId}-${requestDigest.slice(7, 19)}-failed`,
    status: 'failed',
    startedAt,
    finishedAt,
    compositionId: request.lock.compositionId,
    lockDigest,
    requestDigest,
    tool: toolInfo(),
    components: request.lock.picks.map((pick) => ({
      pickId: pick.id,
      role: pick.role,
      source: { ...(pick.source.repository ? { repository: pick.source.repository } : {}), ...(pick.source.commit ? { commit: pick.source.commit } : {}), ...(pick.source.digest ? { artifactDigest: pick.source.digest } : {}) },
      ...(pick.child ? { child: pick.child } : {}),
      status: 'failed',
      outputs: [],
    })),
    diagnostics: [diagnostic],
    environment: machineFacts(),
    limitations: ['no archive was published'],
  });
}

export function composeBundle({ request: requestValue, sources: sourcesValue, outDirectory } = {}) {
  const startedAt = new Date().toISOString();
  const request = validateBundleRequest(requestValue);
  const requestDigest = digestBundleRequest(request);
  const lockDigest = digestLock(request.lock);
  const archivePath = archiveOutputPath(request, outDirectory);
  const resultPath = resultOutputPath(archivePath);
  let temporary;
  let extraction;
  const workspaces = [];
  try {
    const sources = validateCompositionSources(sourcesValue);
    const { roots } = validateSourceRoots(request, sources);
    if (request.output.mode === 'source' && (request.build?.installDependencies || request.build?.runTests)) fail('not-available-yet', 'source mode does not install dependencies or run tests');
    if (request.output.mode === 'source' && request.execution?.network && request.execution.network !== 'off') fail('not-available-yet', 'source mode requires network off');
    if (request.build?.cleanCheckout === false) fail('not-available-yet', 'compose requires cleanCheckout to remain enabled');
    if (request.verification?.verifyGitCommit === false) fail('not-available-yet', 'compose requires verifyGitCommit to remain enabled');
    if (request.lock.inputs?.length) fail('not-available-yet', 'lock inputs are not materialized yet');
    planComposition(request.lock);
    const rootDirectory = asArchivePath(request.output.rootDirectory);
    const buildFacts = machineFacts();
    const pickedFiles = new Map();
    const pickedLifecycle = new Map();
    const pickedOutputEvidence = new Map();
    const pickedRoots = new Map();
    const entrypoints = [];
    const children = [];
    for (const pick of request.lock.picks) {
      const root = roots.get(pick.id);
      if (pick.source.type === 'artifact') {
        const nested = artifactFiles(root, pick, rootDirectory);
        pickedFiles.set(pick.id, nested.files.sort((left, right) => compareUtf16(left.name, right.name)));
        pickedRoots.set(pick.id, [nested.child.root]);
        children.push(nested.child);
        entrypoints.push(...nested.entrypoints);
        continue;
      }
      if (pick.source.subdirectory !== undefined) fail('not-available-yet', `Git subdirectory picks are not materialized yet: ${pick.id}`);
      const actualCommit = gitHead(root);
      if (request.verification?.verifyGitCommit !== false && actualCommit !== pick.source.commit) fail('source_commit_mismatch', `pick ${pick.id} is at ${actualCommit}, expected ${pick.source.commit}`);
      if (request.build?.cleanCheckout !== false && git(root, ['status', '--porcelain', '--untracked-files=all']).trim() !== '') fail('source_dirty', `pick ${pick.id} has a dirty work tree`);
      const declarations = validateDeclarations(root, pick);
      const sourceFiles = collectTrackedFiles(root, pick.id, request.output.rootDirectory, `${rootDirectory}/components/${pick.id}/source`);
      if (request.verification?.verifyTreeDigest && pick.source.treeDigest && treeDigest(sourceFiles) !== pick.source.treeDigest) fail('source_tree_mismatch', `pick ${pick.id} tree digest differs from the lock`);
      const files = request.output.mode === 'source' ? collectTrackedFiles(root, pick.id, request.output.rootDirectory) : [];
      const hasRuntimeSelection = (pick.outputs ?? []).some((output) => output.kind === undefined || output.kind === 'runtime');
      const runtimeMaterializationNeeded = request.output.mode !== 'source' && (EXECUTABLE_PICK_KINDS.has(pick.kind) || hasRuntimeSelection);
      const lifecycleNeeded = request.output.mode !== 'source' && (runtimeMaterializationNeeded || pick.buildProfile !== undefined || ((request.build?.installDependencies === true || request.build?.runTests === true) && EXECUTABLE_PICK_KINDS.has(pick.kind)));
      let lifecycle;
      if (lifecycleNeeded) {
        const workspace = prepareBuildWorkspace(root, pick, request);
        workspaces.push(workspace);
        lifecycle = lifecycleForPick({ pick, targets: declarations.targets, workspace, request, facts: buildFacts.facts });
        const executablePaths = new Set(sourceFiles.filter((file) => file.executable).map((file) => file.relative));
        const runtime = runtimeFilesForPick(workspace, pick, request.output.rootDirectory, request.output.mode, executablePaths);
        files.push(...runtime.files);
        pickedOutputEvidence.set(pick.id, runtime.evidence);
        pickedRoots.set(pick.id, runtime.roots);
        entrypoints.push(...runtime.entrypoints);
      }
      if (request.output.mode === 'runtime-and-source') {
        files.push(...sourceFiles);
        const sourceRoot = `${rootDirectory}/components/${pick.id}/source`;
        pickedRoots.set(pick.id, [...(pickedRoots.get(pick.id) ?? []), sourceRoot]);
      } else if (request.output.mode === 'source') {
        pickedRoots.set(pick.id, [`${rootDirectory}/components/${pick.id}`]);
      } else if (!pickedRoots.has(pick.id)) {
        pickedRoots.set(pick.id, [`${rootDirectory}/components/${pick.id}`]);
      }
      pickedFiles.set(pick.id, files.sort((left, right) => compareUtf16(left.name, right.name)));
      if (lifecycle) pickedLifecycle.set(pick.id, lifecycle);
    }
    const allSourceFiles = [...pickedFiles.values()].flat().sort((left, right) => compareUtf16(left.name, right.name));
    const lockBytes = bytesOf(request.lock);
    const lockName = `${rootDirectory}/lock.json`;
    const lockEntry = { name: lockName, bytes: lockBytes, executable: false, kind: 'metadata' };
    const platformName = `${rootDirectory}/runtime-platform.json`;
    const platformEntry = request.output.mode === 'source' ? undefined : { name: platformName, bytes: bytesOf(buildFacts), executable: false, kind: 'metadata' };
    const manifestFiles = [
      { path: lockName, size: lockBytes.length, sha256: digestBytes(lockBytes), kind: 'metadata' },
      ...(platformEntry ? [{ path: platformEntry.name, size: platformEntry.bytes.length, sha256: digestBytes(platformEntry.bytes), kind: 'metadata' }] : []),
      ...allSourceFiles.map((file) => ({ path: file.name, size: file.bytes.length, sha256: digestBytes(file.bytes), component: file.component, kind: file.kind })),
    ].sort((left, right) => compareUtf16(left.path, right.path));
    const components = request.lock.picks.map((pick) => ({ pickId: pick.id, role: pick.role, kind: pick.kind, ...(pick.source.repository ? { repository: pick.source.repository } : {}), ...(pick.source.commit ? { commit: pick.source.commit } : {}), ...(pick.source.treeDigest ? { sourceDigest: pick.source.treeDigest } : {}), ...(pick.source.digest ? { artifactDigest: pick.source.digest } : {}), ...(pick.buildProfile ? { buildProfile: pick.buildProfile } : {}), outputRoots: pickedRoots.get(pick.id) ?? [`${rootDirectory}/components/${pick.id}`] }));
    const runtimeLimitations = request.output.mode === 'source'
      ? ['source-only bundle', 'dependencies are not installed', 'tests are not run']
      : ['runtime files are selected from declared output paths', 'runtime consumers must execute with network disabled', `runtime platform is ${buildFacts.facts.os}/${buildFacts.facts.architecture} with node ${buildFacts.facts.node}`];
    if (request.output.mode === 'runtime-and-source') runtimeLimitations.push('source files are included alongside runtime files');
    const manifest = validateBundleManifest({ form: 'bitagent.composition.bundle/1', bundleId: `${request.lock.compositionId}-${lockDigest.slice(7, 23)}`, compositionId: request.lock.compositionId, family: request.lock.family, product: request.lock.product, lockDigest, tool: toolInfo(), mode: request.output.mode, components, files: manifestFiles, entrypoints: entrypoints.sort((left, right) => compareUtf16(left.name, right.name)), ...(children.length > 0 ? { children: children.sort((left, right) => compareUtf16(left.pickId, right.pickId)) } : {}), reproducibility: { deterministicArchive: true, sourceDateEpoch: request.build?.sourceDateEpoch ?? 0, environmentPinned: true, limitations: runtimeLimitations } });
    const manifestBytes = bytesOf(manifest);
    const manifestEntry = { name: `${rootDirectory}/manifest.json`, bytes: manifestBytes, executable: false, kind: 'manifest' };
    const zipBytes = writeZip([lockEntry, ...(platformEntry ? [platformEntry] : []), ...allSourceFiles, manifestEntry], request.build?.sourceDateEpoch ?? 0);
    mkdirSync(path.dirname(archivePath), { recursive: true });
    temporary = `${archivePath}.tmp-${process.pid}-${Date.now()}`;
    extraction = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-reopen-'));
    writeFileSync(temporary, zipBytes, { flag: 'wx' });
      verifyArchiveFile({ archivePath: temporary, into: extraction, expectedBundleDigest: digestBytes(zipBytes), expectedLockDigest: lockDigest, expectedManifestDigest: digestBytes(manifestBytes), expectedRootDirectory: request.output.rootDirectory, maxArchiveBytes: request.verification?.maxArchiveBytes });
    if (existsSync(archivePath)) rmSync(archivePath, { force: true });
    renameSync(temporary, archivePath);
    rmSync(extraction, { recursive: true, force: true });
    extraction = undefined;
    rmSync(temporary, { force: true });
    temporary = undefined;
    const finishedAt = new Date().toISOString();
    for (const workspace of workspaces) rmSync(workspace, { recursive: true, force: true });
    workspaces.length = 0;
    const result = validateBundleResult({ form: 'bitagent.composition.bundle-result/1', resultId: `${manifest.bundleId}-${requestDigest.slice(7, 19)}`, status: 'succeeded', startedAt, finishedAt, compositionId: request.lock.compositionId, lockDigest, requestDigest, tool: manifest.tool, archive: { path: archivePath, sha256: digestBytes(zipBytes), bytes: zipBytes.length, manifestDigest: digestBytes(manifestBytes) }, components: request.lock.picks.map((pick) => componentResult(pick, pickedFiles.get(pick.id) ?? [], pickedLifecycle.get(pick.id) ?? {}, pickedOutputEvidence.get(pick.id) ?? [])), diagnostics: [], environment: buildFacts, limitations: runtimeLimitations });
    writeFileSync(resultPath, `${JSON.stringify(result, null, 2)}\n`);
    return { archivePath, resultPath, result, manifest, lockDigest, requestDigest };
  } catch (error) {
    // A failed compose must not leave a stale or partial archive under the requested name.
    if (extraction) { try { rmSync(extraction, { recursive: true, force: true }); } catch { /* preserve original refusal */ } }
    if (temporary) { try { rmSync(temporary, { force: true }); } catch { /* preserve original refusal */ } }
    for (const workspace of workspaces) { try { rmSync(workspace, { recursive: true, force: true }); } catch { /* preserve the original refusal */ } }
    try { rmSync(archivePath, { force: true }); } catch { /* preserve the original refusal */ }
    try {
      const result = failedBundleResult(request, requestDigest, lockDigest, startedAt, error);
      mkdirSync(path.dirname(resultPath), { recursive: true });
      writeFileSync(resultPath, `${JSON.stringify(result, null, 2)}\n`);
      if (error && typeof error === 'object') {
        error.bundleResult = result;
        error.bundleResultPath = resultPath;
      }
    } catch { /* preserve the original refusal if diagnostics cannot be written */ }
    throw error;
  }
}

