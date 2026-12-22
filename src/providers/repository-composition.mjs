import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  bundleManifestForm,
  digestBundleRequest,
  digestLock,
  lockForm,
  machineFactValuesForm,
  planComposition,
  validateBundleManifest,
  validateMachineFactValues,
  validateBundleRequest,
  validateBundleResult,
  validateCompositionSources,
  validateLock,
  validateRepositoryRole,
  validateRepositoryTargets,
  validateVerifiedBundle,
  targetRequirementsSatisfied,
  verifiedBundleForm,
} from '../data/composition/model.mjs';
import { CompositionValidationError } from '../data/errors.mjs';
import { canonicalJson, parseJson } from '../data/json.mjs';
import { runCommand } from './command-runner.mjs';
import { createGitReader } from './repository/git-reader.mjs';
import { writeZip as archiveWriteZip, parseZip as archiveParseZip, extractEntries as archiveExtractEntries } from './zip-format.mjs';
import { verifyArchiveEntries as archiveVerifyArchiveEntries } from './repository/archive-format.mjs';
import { BundleOperationError } from './archive-errors.mjs';
import { bytesOf, compareUtf16, composeBundleDeclaration, decomposeBundleArchive, digestBytes, ensureUniqueArchiveEntries, extractBundleArchive, genericBundleArchiveForm, publishFile, readArchiveBytes, safeArchivePath, writePublishedFile } from './archive-composition.mjs';
import { renderBundleReaderPage } from './bundle-reader-page.mjs';

const SHA1 = /^[0-9a-f]{40}$/;
const SHA256 = /^sha256:[0-9a-f]{64}$/;
const GIT_MAX_BUFFER = 256 * 1024 * 1024;
const GIT_BLOB_MAX_BUFFER = 256 * 1024 * 1024;
const MAX_SOURCE_FILES = 0xFFFF;
const MAX_SOURCE_BYTES = 512 * 1024 * 1024;
// Archive bytes must be stable across checkout line-ending settings. Git may
// materialize this source with CRLF on Windows even though the committed file
// is LF, so normalize before hashing and embedding it.
const TREE_CHECKER_BYTES = Buffer.from(readFileSync(new URL('./repository/verify-tree-standalone.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n'), 'utf8');


const fail = (code, message, details = undefined) => {
  const cause = details !== null && typeof details === 'object' ? details.cause : undefined;
  throw new BundleOperationError(code, message, details, cause === undefined ? undefined : { cause });
};
const { git, canonicalFolder, gitWorktreeRoot, gitHead, gitBlob } = createGitReader({ fail, maxBuffer: GIT_MAX_BUFFER, blobMaxBuffer: GIT_BLOB_MAX_BUFFER, commitPattern: SHA1 });
const slash = (value) => value.split(path.sep).join('/').replaceAll('\\', '/');
const asArchivePath = (value) => slash(value).replace(/^\.\//, '');



function readJsonFile(file) {
  try { return parseJson(readFileSync(file, 'utf8'), file); }
  catch (error) { if (error instanceof BundleOperationError) throw error; fail('schema_invalid', error instanceof Error ? error.message : String(error), { cause: error }); }
}

function validateSourceRoots(request, sources) {
  const lockDigest = digestLock(request.lock);
  if (sources.lockDigest !== lockDigest) fail('identity_mismatch', 'sources lockDigest does not match the request lock');
  const byId = new Map(request.lock.picks.map((pick) => [pick.id, pick]));
  const roots = new Map();
  const canonicalRoots = new Map();
  for (const source of sources.sources) {
    if (!byId.has(source.pickId)) fail('source_selection_invalid', `sources names unknown pick ${source.pickId}`);
    if (roots.has(source.pickId)) fail('source_selection_invalid', `sources names pick ${source.pickId} twice`);
    if (!existsSync(source.root) || !statSync(source.root).isDirectory()) fail('source_invalid', `source root is not a directory: ${source.root}`);
    let canonicalRoot;
    try { canonicalRoot = realpathSync(source.root); }
    catch (error) { fail('source_invalid', `cannot resolve source root ${source.root}: ${error?.message ?? String(error)}`, { cause: error }); }
    const previous = [...canonicalRoots.entries()].find(([, root]) => root === canonicalRoot);
    if (previous !== undefined) fail('source_selection_invalid', `source picks ${previous[0]} and ${source.pickId} resolve to the same canonical directory: ${canonicalRoot}`);
    canonicalRoots.set(source.pickId, canonicalRoot);
    roots.set(source.pickId, source.root);
  }
  for (const pick of request.lock.picks) if (!roots.has(pick.id)) fail('source_selection_invalid', `sources omit pick ${pick.id}`);
  return { byId, roots };
}

function archivePathsOverlap(left, right) {
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

function materializeLockInputs(request, sources, rootDirectory) {
  const declarations = request.lock.inputs ?? [];
  const handoffs = sources.inputs ?? [];
  const byName = new Map(handoffs.map((input) => [input.name, input]));
  const declaredNames = new Set(declarations.map((input) => input.name));
  for (const handoff of handoffs) if (!declaredNames.has(handoff.name)) fail('input_selection_invalid', `sources names unknown lock input ${handoff.name}`);
  const files = [];
  for (const input of declarations) {
    const handoff = byName.get(input.name);
    if (handoff === undefined) fail('input_selection_invalid', `sources omit lock input ${input.name}`);
    let stat;
    try { stat = lstatSync(handoff.root); } catch (error) { fail('input_invalid', `cannot read input ${input.name}: ${error?.message ?? String(error)}`, { name: input.name, cause: error }); }
    if (!stat.isFile() || stat.isSymbolicLink()) fail('input_invalid', `input ${input.name} is not a regular file`, { name: input.name });
    let bytes;
    try { bytes = readFileSync(handoff.root); } catch (error) { fail('input_invalid', `cannot read input ${input.name}: ${error?.message ?? String(error)}`, { name: input.name, cause: error }); }
    const actualDigest = digestBytes(bytes);
    if (actualDigest !== input.digest) fail('input_digest_mismatch', `input ${input.name} digest differs from the lock`, { name: input.name, expected: input.digest, actual: actualDigest });
    const relative = asArchivePath(input.name);
    safeArchivePath(relative);
    files.push({ name: `${rootDirectory}/${relative}`, bytes, executable: false, kind: 'input', mediaType: input.mediaType, inputName: input.name });
  }
  return files;
}

function rejectInputPathOverlaps(inputFiles, reservedPaths) {
  for (const input of inputFiles) {
    for (const reserved of reservedPaths) {
      if (archivePathsOverlap(input.name, reserved)) fail('input_path_collision', `input ${input.inputName} path overlaps ${reserved}`, { input: input.inputName, path: input.name, conflict: reserved });
    }
  }
  for (let index = 0; index < inputFiles.length; index += 1) for (let other = index + 1; other < inputFiles.length; other += 1) {
    if (archivePathsOverlap(inputFiles[index].name, inputFiles[other].name)) fail('input_path_collision', `input paths overlap: ${inputFiles[index].inputName} and ${inputFiles[other].inputName}`, { first: inputFiles[index].name, second: inputFiles[other].name });
  }
}

function validateDeclarations(root, pick, { allowMissingTargets = false } = {}) {
  const roleFile = path.join(root, 'repository-role.json');
  const targetsFile = path.join(root, '.bitagent', 'targets.json');
  if (!existsSync(roleFile)) fail('declaration_invalid', `pick ${pick.id} has no repository-role.json`, { pickId: pick.id });
  if (!allowMissingTargets && !existsSync(targetsFile)) fail('declaration_invalid', `pick ${pick.id} has no .bitagent/targets.json`, { pickId: pick.id });
  const validate = (label, file, reader) => {
    try {
      return reader(readJsonFile(file));
    } catch (error) {
      const code = error?.code ?? (error instanceof CompositionValidationError ? error.code : 'declaration_invalid');
      const pathDetail = error?.path ? ` at ${error.path}` : '';
      fail(code, `pick ${pick.id} ${label} is invalid${pathDetail}: ${error?.message ?? String(error)}`, { pickId: pick.id, path: error?.path, cause: error });
    }
  };
  const role = validate('repository-role.json', roleFile, validateRepositoryRole);
  const targets = existsSync(targetsFile) ? validate('.bitagent/targets.json', targetsFile, validateRepositoryTargets) : undefined;
  // The repository declaration owns a domain role. The lock role is the composition's slot identity, so equal text is
  // neither required nor meaningful for compatibility.
  return { role, targets };
}

function trackedFiles(root, pickId, subdirectory = undefined) {
  const staged = git(root, ['ls-files', '--stage', '-z'], 'buffer').toString('utf8');
  const files = [];
  const selectedDirectory = subdirectory === undefined ? undefined : asArchivePath(subdirectory).replace(/\/$/, '');
  if (selectedDirectory !== undefined) safeArchivePath(selectedDirectory);
  const selectedPrefix = selectedDirectory === undefined ? undefined : `${selectedDirectory}/`;
  let totalBytes = 0;
  for (const record of staged.split('\0')) {
    if (!record) continue;
    const separator = record.indexOf('\t');
    if (separator < 0) fail('source_invalid', `git listed an invalid path for ${pickId}`);
    const header = record.slice(0, separator).split(' ');
    const mode = header[0];
    const relative = record.slice(separator + 1).replaceAll('\\', '/');
    safeArchivePath(relative);
    if (selectedPrefix !== undefined && relative !== selectedDirectory && !relative.startsWith(selectedPrefix)) continue;
    if (files.length >= MAX_SOURCE_FILES) fail('source_resource_limit', `pick ${pickId} has more than ${MAX_SOURCE_FILES} tracked files`, { pickId, limit: MAX_SOURCE_FILES });
    if (mode === '160000') fail('source_symlink', `pick ${pickId} contains a submodule ${relative}`);
    const local = path.join(root, ...relative.split('/'));
    let stat;
    try { stat = lstatSync(local); } catch { fail('source_invalid', `tracked file is missing: ${relative}`); }
    if (stat.isSymbolicLink() || !stat.isFile()) fail('source_symlink', `pick ${pickId} contains a non-regular file ${relative}`);
    // Read the committed blob instead of the checkout bytes. This keeps source archives identical when Git presents
    // LF blobs as CRLF working-tree files on Windows.
    const bytes = gitBlob(root, relative);
    totalBytes += bytes.length;
    if (totalBytes > MAX_SOURCE_BYTES) fail('source_resource_limit', `pick ${pickId} exceeds the ${MAX_SOURCE_BYTES}-byte source limit`, { pickId, limit: MAX_SOURCE_BYTES });
    files.push({ relative, bytes, executable: mode === '100755' });
  }
  if (selectedDirectory !== undefined && files.length === 0) fail('source_invalid', `pick ${pickId} subdirectory has no tracked files: ${selectedDirectory}`, { pickId, subdirectory: selectedDirectory });
  return files;
}

function hasDirtyWorktree(root) {
  // Runtime fixtures and source checkouts may carry an executable bit in the
  // index while the checkout has a different local mode. Git's content diff
  // can ignore that mode-only difference when core.fileMode is disabled. A
  // content change still returns status 1, while command failures are handled
  // as invalid source input.
  const diff = spawnSync('git', ['-c', 'core.fileMode=false', '-C', root, 'diff', '--quiet', '--no-ext-diff', 'HEAD', '--'], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  if (diff.error || (diff.status !== 0 && diff.status !== 1)) {
    const message = diff.stderr?.toString?.().trim() || diff.error?.message || `git exited with status ${diff.status}`;
    fail('source_invalid', message);
  }
  if (diff.status === 1) return true;
  return git(root, ['ls-files', '--others', '--exclude-standard']).trim() !== '';
}

function collectTrackedFiles(root, pickId, rootDirectory, componentRoot = undefined, subdirectory = undefined) {
  const prefix = componentRoot ?? `${asArchivePath(rootDirectory)}/components/${pickId}`;
  const files = trackedFiles(root, pickId, subdirectory).map((file) => ({
    ...file,
    name: `${prefix}/${file.relative}`,
    kind: 'source',
    component: pickId,
  }));
  files.sort((left, right) => compareUtf16(left.name, right.name));
  return files;
}

function copyTrackedFiles(root, workspace, pickId, subdirectory = undefined) {
  for (const file of trackedFiles(root, pickId, subdirectory)) {
    const destination = path.join(workspace, ...file.relative.split('/'));
    mkdirSync(path.dirname(destination), { recursive: true });
    writeFileSync(destination, file.bytes, { flag: 'wx' });
    if (file.executable) chmodSync(destination, 0o755);
  }
}

function treeDigest(files) {
  const value = files.map((item) => `${item.relative}\0${digestBytes(item.bytes)}\0${item.executable ? '755' : '644'}\n`).join('');
  return digestBytes(Buffer.from(value, 'utf8'));
}

function toolInfo() {
  const packageFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..', 'package.json');
  let version = process.env.BITAGENT_TOOL_VERSION;
  if (!version) {
    try { version = JSON.parse(readFileSync(packageFile, 'utf8')).version; } catch { /* package metadata is optional when installed */ }
  }
  if (typeof version !== 'string' || version.length === 0) version = 'unknown';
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

const RUNTIME_PLATFORM_FACTS = Object.freeze(['os', 'architecture']);

function verifyRuntimePlatform(entries, checked) {
  if (checked.manifest.mode === 'source') return;
  const platformName = checked.rootDirectory ? `${checked.rootDirectory}/runtime-platform.json` : 'runtime-platform.json';
  const platformEntry = entries.find((entry) => entry.name === platformName);
  if (!platformEntry) fail('runtime_platform_missing', `runtime archive does not contain ${platformName}`);
  let platform;
  try {
    platform = validateMachineFactValues(parseJson(platformEntry.bytes.toString('utf8'), 'runtime platform'));
  } catch (error) {
    fail('runtime_platform_invalid', `runtime platform ${platformName} is invalid: ${error?.message ?? String(error)}`, { path: platformName, cause: error });
  }
  const actual = machineFacts().facts;
  const differences = RUNTIME_PLATFORM_FACTS
    .filter((name) => platform.facts[name] !== actual[name])
    .map((name) => ({ name, expected: platform.facts[name], actual: actual[name] }));
  if (differences.length > 0) {
    const detail = differences.map((difference) => `${difference.name} expected ${difference.expected ?? '<missing>'}, running on ${difference.actual ?? '<missing>'}`).join('; ');
    fail('runtime_platform_mismatch', `runtime platform does not match this machine: ${detail}`, { path: platformName, differences, expected: platform.facts, actual });
  }
}

const EXECUTABLE_PICK_KINDS = new Set(['implementation', 'harness', 'runner', 'runtime', 'tool']);

function safeWorkspacePath(workspace, relative, field = 'path') {
  const normalized = relative.replaceAll('\\', '/');
  const candidate = path.resolve(workspace, ...normalized.split('/'));
  const lexical = path.relative(workspace, candidate);
  if (lexical !== '' && (lexical.startsWith(`..${path.sep}`) || path.isAbsolute(lexical))) fail('runtime_output_invalid', `${field} escapes the build workspace`);
  return candidate;
}

function safeSymlinkTarget(value, field = 'runtime symlink target') {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0') || value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) {
    fail('runtime_symlink', `${field} must be a non-empty relative POSIX path`);
  }
  return value;
}

function commandForTarget(target, targetName) {
  if (!target.commands) return undefined;
  const candidates = [process.platform, process.platform === 'win32' ? 'windows' : undefined, process.platform === 'darwin' ? 'macos' : undefined, process.platform === 'linux' ? 'linux' : undefined, process.platform === 'win32' ? undefined : 'posix', 'any'].filter(Boolean);
  for (const candidate of candidates) if (target.commands[candidate] !== undefined) return target.commands[candidate];
  fail('build_target_unavailable', `target ${targetName} has no command for ${process.platform}`);
}

function effectiveNetworkPolicy(request) {
  return request.execution?.network ?? request.lock.policy?.network ?? 'off';
}

// Expand a target declaration into the exact leaf-command sequence that a
// consumer must run. Build/test lifecycle traversal uses the same
// child-before-parent order. A separate expansion is intentional because a
// consumer run starts from a fresh unpacked tree, so commands skipped as
// already executed during composition still belong in the run profile.
function commandSequenceForTarget(targets, targetName, active = new Set(), emitted = new Set()) {
  const target = targets.targets[targetName];
  if (target === undefined) fail('build_target_missing', `target ${targetName} is missing`, { target: targetName });
  if (active.has(targetName)) fail('build_target_cycle', `target ${targetName} has a child cycle`, { target: targetName });
  if (emitted.has(targetName)) return [];
  active.add(targetName);
  const sequence = [];
  for (const child of target.children ?? []) sequence.push(...commandSequenceForTarget(targets, child, active, emitted));
  if (target.commands) sequence.push({ name: targetName, target });
  active.delete(targetName);
  emitted.add(targetName);
  return sequence;
}

function lifecycleEnvironment(request, sourceEnvironment = {}) {
  const environment = { ...process.env, ...(request.execution?.environment ?? {}), ...sourceEnvironment };
  if (effectiveNetworkPolicy(request) === 'off') {
    // npm honours this switch before it resolves a package. This is an
    // advisory tool setting, not a kernel-enforced network sandbox.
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

function programAvailable(program) {
  if (typeof program !== 'string' || program.trim() === '') return false;
  if (path.isAbsolute(program) || program.includes('/') || program.includes('\\')) return existsSync(program);
  try {
    const resolver = process.platform === 'win32' ? 'where.exe' : 'which';
    const output = execFileSync(resolver, [program], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return output.length > 0;
  } catch {
    return false;
  }
}

function declaredProgramNeeds(target) {
  return (target?.requires?.needs ?? []).flatMap((rawNeed) => {
    if (typeof rawNeed === 'string') {
      const match = rawNeed.trim().match(/^([^\s]+)(?:\s*>=\s*(\S+))?$/u);
      return match === null ? [] : [{ program: match[1], version: match[2] }];
    }
    return rawNeed?.program === undefined ? [] : [rawNeed];
  });
}

function checkProgramNeeds(target, pickId, targetName) {
  for (const need of declaredProgramNeeds(target)) {
    if (need.optional === true || programAvailable(need.program)) continue;
    fail('build_requirements_unsatisfied', `target ${targetName} requires program ${need.program}, which is not available`, {
      pickId,
      target: targetName,
      category: 'program',
      program: need.program,
      reason: 'missing',
    });
  }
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

function abortError(signal) {
  if (!signal?.aborted) return undefined;
  return new BundleOperationError('execution_cancelled', 'composition was cancelled by the caller');
}

function throwIfAborted(signal) {
  const error = abortError(signal);
  if (error) throw error;
}

async function runTargetCommand({ pickId, targetName, target, command, workspace, request, facts, sourceEnvironment, signal }) {
  if (!targetRequirementsSatisfied(target, facts)) fail('build_requirements_unsatisfied', `target ${targetName} requirements are not satisfied on this machine`, { pickId, target: targetName });
  checkProgramNeeds(target, pickId, targetName);
  if (target.argsRequired === true) fail('build_target_args_required', `target ${targetName} requires caller arguments that the bundle request does not declare`, { pickId, target: targetName });
  const executable = commandExecutable(command);
  const started = Date.now();
  const result = await runCommand([executable.file, ...executable.args], {
    cwd: workspace,
    env: lifecycleEnvironment(request, sourceEnvironment),
    timeoutMs: request.execution?.timeoutMs,
    maxStdoutBytes: 32 * 1024 * 1024,
    maxStderrBytes: 32 * 1024 * 1024,
    signal,
    windowsHide: true,
  });
  const stdout = Buffer.from(result.stdout ?? Buffer.alloc(0));
  const stderr = Buffer.from(result.stderr ?? Buffer.alloc(0));
  const durationMs = Date.now() - started;
  if (result.status === 'cancelled') fail('execution_cancelled', `command ${targetName} was cancelled`, { pickId, target: targetName, commandStatus: result.status, stdoutBytes: stdout.length, stderrBytes: stderr.length });
  if (result.status === 'timed_out') fail('execution_timeout', `command ${targetName} timed out`, { pickId, target: targetName, commandStatus: result.status, stdoutBytes: stdout.length, stderrBytes: stderr.length });
  if (result.status === 'output_limit') fail('execution_output_limit', `command ${targetName} exceeded its output limit`, { pickId, target: targetName, commandStatus: result.status, stdoutBytes: stdout.length, stderrBytes: stderr.length });
  if (result.status === 'spawn_failed') fail('execution_spawn_failed', `command ${targetName} could not start`, { pickId, target: targetName, commandStatus: result.status, cause: result.errorMessage });
  const status = result.status === 'passed' ? 'passed' : 'failed';
  const exitCode = result.exitCode === null || result.exitCode === undefined ? 1 : result.exitCode;
  const error = result.status === 'passed' ? undefined : Object.assign(new Error(result.errorMessage ?? `command ${result.status}`), { code: result.errorCode ?? result.status });
  return {
    name: targetName,
    status,
    operation: `${targetName}: ${command.join(' ')}`,
    exitCode,
    stdout,
    stderr,
    durationMs,
    ...(error ? { error } : {}),
    commandStatus: result.status,
    targetPurpose: target.purpose,
    targetName,
    pickId,
  };
}

function lifecycleStep(steps, operation, request) {
  if (steps.length === 0) return undefined;
  const failed = steps.find((step) => step.status === 'failed');
  const commands = [...new Set(steps.map((step) => step.targetName).filter((name) => typeof name === 'string'))];
  return {
    status: failed ? 'failed' : 'passed',
    operation,
    ...(failed ? { exitCode: failed.exitCode } : {}),
    stdoutDigest: digestBytes(Buffer.concat(steps.map((step) => step.stdout))),
    stderrDigest: digestBytes(Buffer.concat(steps.map((step) => step.stderr))),
    durationMs: steps.reduce((total, step) => total + step.durationMs, 0),
    network: { policy: effectiveNetworkPolicy(request), enforced: false, commands },
  };
}

function resultStep(step, order) {
  return {
    name: step.name ?? step.targetName ?? step.operation,
    order,
    status: step.status,
    operation: step.operation,
    ...(step.exitCode === undefined ? {} : { exitCode: step.exitCode }),
    stdoutDigest: digestBytes(step.stdout),
    stderrDigest: digestBytes(step.stderr),
    durationMs: step.durationMs,
  };
}

function testReportForSteps(pickId, steps) {
  const counts = {
    total: steps.length,
    passed: steps.filter((step) => step.status === 'passed').length,
    failed: steps.filter((step) => step.status === 'failed').length,
    skipped: steps.filter((step) => step.status === 'skipped').length,
  };
  const testCounts = testCountsForSteps(steps);
  return {
    form: 'bitagent.composition.test-report/1',
    pickId,
    status: counts.failed > 0 ? 'failed' : (counts.total === 0 ? 'skipped' : 'passed'),
    counts,
    testCounts,
    steps: steps.map((step, index) => ({
      index,
      operation: step.operation,
      status: step.status,
      ...(step.exitCode === undefined ? {} : { exitCode: step.exitCode }),
      stdout: step.stdout.toString('base64'),
      stderr: step.stderr.toString('base64'),
      stdoutDigest: digestBytes(step.stdout),
      stderrDigest: digestBytes(step.stderr),
    })),
  };
}

// Node's built-in test runner emits a compact summary such as
// "ℹ tests 33", "ℹ pass 33", and "ℹ skipped 0". Keep lifecycle step counts
// in counts for compatibility, while exposing test-case counts separately
// for reader-facing summaries. A command that does not publish a test summary
// contributes zero test cases instead of making one lifecycle step look like
// one passing test.
function testCountsForSteps(steps) {
  const totals = { total: 0, passed: 0, failed: 0, skipped: 0 };
  let observed = false;
  for (const step of steps) {
    const output = `${step.stdout?.toString('utf8') ?? ''}\n${step.stderr?.toString('utf8') ?? ''}`;
    const values = {};
    for (const match of output.matchAll(/^\s*(?:[#ℹ]\s*)?(tests?|pass|fail|skipped)\s+(\d+)\s*$/gim)) {
      const key = match[1].toLowerCase() === 'tests' ? 'test' : match[1].toLowerCase();
      values[key] = Number(match[2]);
    }
    if (values.test === undefined && values.pass === undefined && values.fail === undefined && values.skipped === undefined) continue;
    observed = true;
    const total = values.test ?? ((values.pass ?? 0) + (values.fail ?? 0) + (values.skipped ?? 0));
    totals.total += total;
    totals.passed += values.pass ?? Math.max(0, total - (values.fail ?? 0) - (values.skipped ?? 0));
    totals.failed += values.fail ?? 0;
    totals.skipped += values.skipped ?? 0;
  }
  return observed ? totals : { total: 0, passed: 0, failed: 0, skipped: 0 };
}

async function runTarget({ pickId, targets, targetName, workspace, request, facts, sourceEnvironment, state, allowTestFailure, signal }) {
  throwIfAborted(signal);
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
    const childSteps = await runTarget({ pickId, targets, targetName: child, workspace, request, facts, sourceEnvironment, state, allowTestFailure, signal });
    steps.push(...childSteps);
    if (childSteps.some((step) => step.status === 'failed')) {
      state.stack.delete(targetName);
      state.executed.add(targetName);
      return steps;
    }
  }
  if (target.commands) {
    const command = commandForTarget(target, targetName);
    const step = await runTargetCommand({ pickId, targetName, target, command, workspace, request, facts, sourceEnvironment, signal });
    steps.push(step);
    if (step.status === 'failed' && (target.purpose !== 'test' || !allowTestFailure)) {
      const detail = step.error?.message ?? `exit code ${step.exitCode}`;
      const code = step.commandStatus === 'cancelled'
        ? 'execution_cancelled'
        : (step.commandStatus === 'timed_out'
          ? 'execution_timeout'
          : (target.purpose === 'test' ? 'build_test_failed' : 'build_command_failed'));
      fail(code, `target ${targetName} for pick ${pickId} failed: ${detail}`, { pickId, target: targetName, exitCode: step.exitCode, commandStatus: step.commandStatus });
    }
  }
  state.stack.delete(targetName);
  state.executed.add(targetName);
  return steps;
}

async function lifecycleForPick({ pick, targets, workspace, request, facts, sourceEnvironment = {}, signal }) {
  const state = { executed: new Set(), stack: new Set() };
  const buildSteps = [];
  const testSteps = [];
  if (request.build?.installDependencies === true) {
    if (targets.targets.install === undefined) fail('build_target_missing', `pick ${pick.id} has no install target`, { pickId: pick.id, target: 'install' });
    buildSteps.push(...await runTarget({ pickId: pick.id, targets, targetName: 'install', workspace, request, facts, sourceEnvironment, state, allowTestFailure: false, signal }));
  }
  const profileName = pick.buildProfile;
  const profile = profileName === undefined ? undefined : targets.targets[profileName];
  if (profileName !== undefined && profile === undefined) fail('build_target_missing', `pick ${pick.id} declares unknown buildProfile ${profileName}`, { pickId: pick.id, target: profileName });
  if (profileName !== undefined && profile?.purpose !== 'test' && request.output.mode !== 'source') {
    buildSteps.push(...await runTarget({ pickId: pick.id, targets, targetName: profileName, workspace, request, facts, sourceEnvironment, state, allowTestFailure: false, signal }));
  }
  if (request.build?.runTests === true) {
    const testName = profile?.purpose === 'test' ? profileName : (targets.targets.test === undefined ? undefined : 'test');
    if (testName === undefined) fail('build_target_missing', `pick ${pick.id} has no test target`, { pickId: pick.id, target: 'test' });
    testSteps.push(...await runTarget({ pickId: pick.id, targets, targetName: testName, workspace, request, facts, sourceEnvironment, state, allowTestFailure: request.build?.failOnTestFailure !== true, signal }));
  }
  const executedSteps = [...buildSteps, ...testSteps];
  return {
    build: lifecycleStep(buildSteps, 'build', request),
    tests: lifecycleStep(testSteps, 'test', request),
    steps: executedSteps.map((step, index) => resultStep(step, index + 1)),
    testReport: testReportForSteps(pick.id, testSteps),
  };
}

function testReportEntry(rootDirectory, pickId, report) {
  const bytes = bytesOf(report);
  return { name: `${rootDirectory}/reports/${pickId}.json`, bytes, executable: false, kind: 'test-report', component: pickId };
}

function collectOutputFiles(workspace, selectedPath, output, archiveRoot, pickId, executablePaths = new Set()) {
  const root = safeWorkspacePath(workspace, selectedPath, `pick ${pickId} output ${output.name}`);
  if (!existsSync(root)) {
    if (output.required === false) return { files: [], evidence: [], entrypoints: [] };
    fail('runtime_output_missing', `required output ${output.name} is missing for pick ${pickId}`, { pickId, output: output.name, path: selectedPath });
  }
  const files = [];
  const evidence = [];
  const entrypoints = [];
  const selectionRoot = canonicalFolder(root);
  const visit = (candidate, relativeToWorkspace, relativeToSelection) => {
    let stat;
    try { stat = lstatSync(candidate); } catch { fail('runtime_output_invalid', `output ${output.name} disappeared while composing`, { pickId, output: output.name }); }
    if (stat.isSymbolicLink()) {
      const rawTarget = readlinkSync(candidate, 'utf8');
      let resolved;
      try { resolved = canonicalFolder(realpathSync(candidate)); } catch {
        fail('runtime_symlink', `runtime output ${output.name} contains an unresolved symbolic link`, { pickId, output: output.name, path: relativeToWorkspace });
      }
      const target = path.isAbsolute(rawTarget) || /^[A-Za-z]:[\\/]/.test(rawTarget)
        ? slash(path.relative(path.dirname(candidate), resolved))
        : rawTarget.replaceAll('\\', '/');
      safeSymlinkTarget(target, `runtime output ${output.name} symlink target at ${relativeToWorkspace}`);
      const resolvedRelative = path.relative(selectionRoot, resolved);
      if (resolvedRelative === '' || resolvedRelative === '..' || resolvedRelative.startsWith(`..${path.sep}`) || path.isAbsolute(resolvedRelative)) {
        fail('runtime_symlink', `runtime output ${output.name} links outside its selected output`, { pickId, output: output.name, path: relativeToWorkspace });
      }
      const targetStat = lstatSync(resolved);
      if (!targetStat.isFile() && !targetStat.isDirectory()) fail('runtime_symlink', `runtime output ${output.name} links to a non-regular entry`, { pickId, output: output.name, path: relativeToWorkspace });
      const name = `${archiveRoot}/${relativeToWorkspace}`;
      if (files.some((file) => file.name === name)) fail('runtime_output_collision', `runtime outputs for pick ${pickId} overlap at ${name}`, { pickId, path: name });
      const bytes = Buffer.from(target, 'utf8');
      files.push({ name, relative: relativeToWorkspace, bytes, executable: false, type: 'symlink', linkTarget: target, kind: 'runtime', component: pickId, outputName: output.name });
      evidence.push({ name: `${output.name}/${relativeToSelection.replace(/^\.\//, '')}`, path: name, sha256: digestBytes(bytes), bytes: bytes.length, present: true });
      if (relativeToSelection === '.') entrypoints.push({ name: output.name, path: name, component: pickId });
      return;
    }
    if (stat.isDirectory()) {
      for (const child of readdirSync(candidate).sort(compareUtf16)) visit(path.join(candidate, child), `${relativeToWorkspace}/${child}`.replace(/^\//, ''), `${relativeToSelection}/${child}`.replace(/^\//, ''));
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
  const declaredSelections = (pick.outputs ?? []).filter((output) => output.kind === undefined || output.kind === 'runtime');
  // A named runOutput is the consumer's selection. Materialize only that
  // declared output so an archive does not silently include sibling outputs
  // that the selected command cannot reach. With no named selection, retain
  // the existing whole-component behavior for multi-output runs.
  const selections = pick.runOutput === undefined
    ? declaredSelections
    : declaredSelections.filter((output) => output.name === pick.runOutput);
  if (selections.length === 0) {
    if (pick.runOutput !== undefined && declaredSelections.length > 0) {
      fail('runtime_output_missing', `runOutput ${pick.runOutput} is not a declared runtime output for pick ${pick.id}`, { pickId: pick.id, output: pick.runOutput });
    }
    if (EXECUTABLE_PICK_KINDS.has(pick.kind)) fail('runtime_output_missing', `runtime pick ${pick.id} declares no runtime output`, { pickId: pick.id });
    return { files: [], evidence: [], entrypoints: [], roots: [], outputRoots: new Map() };
  }
  const componentRoot = `${asArchivePath(rootDirectory)}/components/${pick.id}`;
  const archiveRoot = mode === 'runtime' ? componentRoot : `${componentRoot}/runtime`;
  const files = [];
  const evidence = [];
  const entrypoints = [];
  const outputRoots = new Map();
  for (const output of selections) {
    const relativeOutput = asArchivePath(output.path);
    outputRoots.set(output.name, relativeOutput === '.' || relativeOutput === '' ? archiveRoot : `${archiveRoot}/${relativeOutput}`);
    const collected = collectOutputFiles(workspace, output.path, output, archiveRoot, pick.id, executablePaths);
    files.push(...collected.files);
    evidence.push(...collected.evidence);
    entrypoints.push(...collected.entrypoints);
  }
  ensureUniqueArchiveEntries(files, 'runtime_output_collision');
  return { files: files.sort((left, right) => compareUtf16(left.name, right.name)), evidence, entrypoints, roots: [archiveRoot], outputRoots };
}

function commandRequirements(target, targetName = undefined) {
  const needs = [...(target.requires?.needs ?? [])];
  const unchecked = needs.flatMap((rawNeed) => {
    const kind = rawNeed !== null && typeof rawNeed === 'object'
      ? (Object.hasOwn(rawNeed, 'address')
        ? 'address'
        : (Object.hasOwn(rawNeed, 'secret')
          ? 'secret'
          : (Object.hasOwn(rawNeed, 'repository') ? 'repository' : undefined)))
      : undefined;
    return kind === undefined ? [] : [{
      target: targetName ?? 'unknown',
      kind,
      status: 'unchecked',
      reason: 'v1 repository runner cannot observe this requirement',
    }];
  });
  return {
    facts: [...(target.requires?.facts ?? [])],
    needs,
    ...(unchecked.length === 0 ? {} : { unchecked }),
  };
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

function targetSourceBindings({ pick, targets, request, roots, declarations }) {
  const bindings = [];
  for (const source of targets.sources ?? []) {
    const matches = request.lock.picks.filter((candidate) => {
      if (candidate.source?.type !== 'git' || candidate.source.repository !== source.repository) return false;
      const candidateDeclaration = declarations.get(candidate.id);
      return candidateDeclaration?.role?.role === source.role;
    });
    if (matches.length === 0) fail('build_source_missing', `pick ${pick.id} target source ${source.id} has no matching locked repository`, { pickId: pick.id, source });
    if (matches.length > 1) fail('build_source_ambiguous', `pick ${pick.id} target source ${source.id} matches more than one locked repository`, { pickId: pick.id, source, picks: matches.map((candidate) => candidate.id) });
    const matchedPick = matches[0];
    const sourceRoot = roots.get(matchedPick.id);
    if (sourceRoot === undefined) fail('build_source_missing', `pick ${pick.id} target source ${source.id} has no handed-over checkout`, { pickId: pick.id, source });
    const relative = `.bitagent/target-sources/${source.id}`;
    bindings.push({ source, pick: matchedPick, root: sourceRoot, relative });
  }
  return bindings;
}

function materializeTargetSources(workspace, bindings) {
  const environment = {};
  for (const binding of bindings) {
    const destination = safeWorkspacePath(workspace, binding.relative, `target source ${binding.source.id}`);
    mkdirSync(destination, { recursive: true });
    copyTrackedFiles(binding.root, destination, binding.pick.id, binding.pick.source.subdirectory);
    environment[binding.source.pathVariable] = destination;
  }
  return environment;
}

function componentResult(pick, files, lifecycle = {}, outputEvidence = []) {
  return {
    pickId: pick.id,
    role: pick.role,
    source: {
      ...(pick.source.repository ? { repository: pick.source.repository } : {}),
      ...(pick.source.commit ? { commit: pick.source.commit } : {}),
      ...(pick.source.treeDigest ? { treeDigest: pick.source.treeDigest } : {}),
    },
    status: 'succeeded',
    ...(lifecycle.build ? { build: lifecycle.build } : {}),
    ...(lifecycle.tests ? { tests: lifecycle.tests } : {}),
    ...(lifecycle.steps?.length ? { steps: lifecycle.steps } : {}),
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

export function verifyArchiveFile({ archivePath, into, expectedBundleDigest, expectedLockDigest, expectedManifestDigest, expectedRootDirectory, maxArchiveBytes } = {}) {
  const { archive, bytes, limits } = readArchiveBytes(archivePath, maxArchiveBytes);
  if (expectedBundleDigest && digestBytes(bytes) !== expectedBundleDigest) fail('bundle_digest_mismatch', 'archive digest differs from expected bundle digest');
  const entries = archiveParseZip(bytes, limits);
  const checked = archiveVerifyArchiveEntries(entries, { lockDigest: expectedLockDigest, manifestDigest: expectedManifestDigest, rootDirectory: expectedRootDirectory });
  verifyRuntimePlatform(entries, checked);
  const destination = path.resolve(into);
  if (existsSync(destination) && (!statSync(destination).isDirectory() || readdirSync(destination).length !== 0)) fail('archive_invalid', `extraction folder is not empty: ${destination}`);
  archiveExtractEntries(entries, destination);
  const proof = validateVerifiedBundle({ form: verifiedBundleForm, bundleId: checked.manifest.bundleId, bundleDigest: digestBytes(bytes), lockDigest: checked.lockDigest, manifestDigest: checked.manifestDigest, entrypoints: checked.manifest.entrypoints, ...(checked.manifest.commands === undefined ? {} : { commands: checked.manifest.commands }), ...(checked.manifest.requirements === undefined ? {} : { requirements: checked.manifest.requirements }) });
  return { proof, manifest: checked.manifest, lock: checked.lock, archivePath: archive, into: destination, bytes: bytes.length };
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
      source: { ...(pick.source.repository ? { repository: pick.source.repository } : {}), ...(pick.source.commit ? { commit: pick.source.commit } : {}) },
      status: 'failed',
      outputs: [],
    })),
    diagnostics: [diagnostic],
    environment: machineFacts(),
    limitations: ['no archive was published'],
  });
}

export async function composeBundle({ request: requestValue, sources: sourcesValue, outDirectory, signal } = {}) {
  const startedAt = new Date().toISOString();
  if (signal !== undefined && (typeof signal !== 'object' || typeof signal.addEventListener !== 'function')) fail('execution_invalid', 'signal must be an AbortSignal');
  throwIfAborted(signal);
  const request = validateBundleRequest(requestValue);
  const requestDigest = digestBundleRequest(request);
  const lockDigest = digestLock(request.lock);
  const archivePath = archiveOutputPath(request, outDirectory);
  const resultPath = resultOutputPath(archivePath);
  const resultPreviouslyPublished = existsSync(resultPath);
  let temporary;
  let extraction;
  const workspaces = [];
  try {
    const sources = validateCompositionSources(sourcesValue);
    const { roots } = validateSourceRoots(request, sources);
    if (request.output.includeEvidence === true) fail('not-available-yet', 'evidence archive entries are not defined by the bundle manifest contract');
    if (request.output.mode === 'source' && (request.build?.installDependencies || request.build?.runTests)) fail('not-available-yet', 'source mode does not install dependencies or run tests');
    if (request.output.mode === 'source' && request.execution?.network && request.execution.network !== 'off') fail('not-available-yet', 'source mode requires network off');
    if (request.build?.cleanCheckout === false) fail('not-available-yet', 'compose requires cleanCheckout to remain enabled');
    if (request.verification?.verifyGitCommit === false) fail('not-available-yet', 'compose requires verifyGitCommit to remain enabled');
    planComposition(request.lock);
    const rootDirectory = asArchivePath(request.output.rootDirectory);
    const inputFiles = materializeLockInputs(request, sources, rootDirectory);
    const buildFacts = machineFacts();
    // Validate every handed-over checkout and declaration before any build command
    // runs. This also makes target source resolution independent of lock pick order.
    const declarationsByPick = new Map();
    for (const pick of request.lock.picks) {
      const root = roots.get(pick.id);
      const actualCommit = gitHead(root);
      if (request.verification?.verifyGitCommit !== false && actualCommit !== pick.source.commit) fail('source_commit_mismatch', `pick ${pick.id} is at ${actualCommit}, expected ${pick.source.commit}`);
      if (request.build?.cleanCheckout !== false && hasDirtyWorktree(root)) fail('source_dirty', `pick ${pick.id} has a dirty work tree`);
      const sourceOnly = request.output.mode === 'source' && pick.source.subdirectory !== undefined;
      declarationsByPick.set(pick.id, validateDeclarations(root, pick, { allowMissingTargets: sourceOnly }));
    }
    const pickedFiles = new Map();
    const pickedLifecycle = new Map();
    const pickedTestReports = new Map();
    const pickedOutputEvidence = new Map();
    const pickedRoots = new Map();
    const selectedSourceDigests = new Map();
    const entrypoints = [];
    const commands = [];
    const requirementFacts = [];
    const requirementNeeds = [];
    const requirementUnchecked = [];
    for (const pick of request.lock.picks) {
      const root = roots.get(pick.id);
      if (pick.source.subdirectory !== undefined && request.output.mode !== 'source') fail('not-available-yet', `Git subdirectory picks are source-only: ${pick.id}`);
      const sourceOnly = request.output.mode === 'source' && pick.source.subdirectory !== undefined;
      const declarations = declarationsByPick.get(pick.id);
      if (pick.runProfile !== undefined && request.output.mode === 'source') fail('not-available-yet', `runProfile requires a runtime output: ${pick.id}`);
      const sourceFiles = collectTrackedFiles(root, pick.id, request.output.rootDirectory, `${rootDirectory}/components/${pick.id}/source`, pick.source.subdirectory);
      const selectedTreeDigest = pick.source.subdirectory === undefined ? undefined : treeDigest(sourceFiles);
      if (selectedTreeDigest !== undefined) selectedSourceDigests.set(pick.id, selectedTreeDigest);
      if (request.verification?.verifyTreeDigest && pick.source.treeDigest && treeDigest(sourceFiles) !== pick.source.treeDigest) fail('source_tree_mismatch', `pick ${pick.id} tree digest differs from the lock`);
      const files = request.output.mode === 'source' ? collectTrackedFiles(root, pick.id, request.output.rootDirectory, undefined, pick.source.subdirectory) : [];
      const hasRuntimeSelection = (pick.outputs ?? []).some((output) => output.kind === undefined || output.kind === 'runtime');
      const runtimeMaterializationNeeded = request.output.mode !== 'source' && (EXECUTABLE_PICK_KINDS.has(pick.kind) || hasRuntimeSelection);
      const lifecycleNeeded = request.output.mode !== 'source' && (runtimeMaterializationNeeded || pick.buildProfile !== undefined || pick.runProfile !== undefined || ((request.build?.installDependencies === true || request.build?.runTests === true) && EXECUTABLE_PICK_KINDS.has(pick.kind)));
      let lifecycle;
      if (lifecycleNeeded) {
        const workspace = prepareBuildWorkspace(root, pick, request);
        workspaces.push(workspace);
        const bindings = targetSourceBindings({ pick, targets: declarations.targets, request, roots, declarations: declarationsByPick });
        const sourceEnvironment = materializeTargetSources(workspace, bindings);
        lifecycle = await lifecycleForPick({ pick, targets: declarations.targets, workspace, request, facts: buildFacts.facts, sourceEnvironment, signal });
        const executablePaths = new Set(sourceFiles.filter((file) => file.executable).map((file) => file.relative));
        const runtime = runtimeFilesForPick(workspace, pick, request.output.rootDirectory, request.output.mode, executablePaths);
        if (runtimeMaterializationNeeded && runtime.files.length === 0) {
          fail('output_empty', `pick ${pick.id} produced no runtime output files`, { pickId: pick.id });
        }
        files.push(...runtime.files);
        pickedOutputEvidence.set(pick.id, runtime.evidence);
        pickedRoots.set(pick.id, runtime.roots);
        entrypoints.push(...runtime.entrypoints);
        if (pick.runProfile !== undefined) {
          const target = declarations.targets.targets[pick.runProfile];
          if (target === undefined) fail('build_target_missing', `pick ${pick.id} declares no run target ${pick.runProfile}`, { pickId: pick.id, target: pick.runProfile });
          const commandSequence = commandSequenceForTarget(declarations.targets, pick.runProfile);
          if (commandSequence.length === 0) fail('build_target_unavailable', `run target ${pick.runProfile} has no command`, { pickId: pick.id, target: pick.runProfile });
          const runtimeOutputs = (pick.outputs ?? []).filter((output) => output.kind === undefined || output.kind === 'runtime');
          const outputName = pick.runOutput ?? (runtimeOutputs.length === 1 ? runtimeOutputs[0].name : undefined);
          const cwd = outputName === undefined
            ? runtime.roots[0]
            : runtime.outputRoots.get(outputName);
          if (cwd === undefined) {
            if (runtimeOutputs.length > 1 && pick.runOutput === undefined) fail('runtime_output_missing', `pick ${pick.id} has no materialized runtime root for its run target`, { pickId: pick.id });
            fail('runtime_output_missing', `runOutput ${outputName} is not a materialized runtime output for pick ${pick.id}`, { pickId: pick.id, output: outputName });
          }
          commandSequence.forEach((entry, index) => {
            const requires = commandRequirements(entry.target, entry.name);
            const name = commandSequence.length === 1 ? `${pick.id}/${pick.runProfile}` : `${pick.id}/${pick.runProfile}/${index + 1}-${entry.name}`;
            commands.push({ name, target: entry.name, component: pick.id, cwd, argv: commandForTarget(entry.target, entry.name), requires });
            requirementFacts.push(...requires.facts);
            requirementNeeds.push(...requires.needs);
            requirementUnchecked.push(...(requires.unchecked ?? []));
          });
        }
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
      if (lifecycle) {
        pickedLifecycle.set(pick.id, lifecycle);
        pickedTestReports.set(pick.id, lifecycle.testReport);
      }
    }
    const allSourceFiles = [...pickedFiles.values()].flat().sort((left, right) => compareUtf16(left.name, right.name));
    ensureUniqueArchiveEntries(allSourceFiles, 'archive_invalid');
    const lockBytes = bytesOf(request.lock);
    const lockName = `${rootDirectory}/lock.json`;
    const lockEntry = { name: lockName, bytes: lockBytes, executable: false, kind: 'metadata' };
    const platformName = `${rootDirectory}/runtime-platform.json`;
    const platformEntry = request.output.mode === 'source' ? undefined : { name: platformName, bytes: bytesOf(buildFacts), executable: false, kind: 'metadata' };
    // Consumers invoke this with `node`, so its archive mode must remain false.
    // That lets the standalone checker diagnose mode loss in other files after a
    // mode-dropping extraction without failing on its own entry.
    const checkerEntry = { name: `${rootDirectory}/verify-tree.mjs`, bytes: TREE_CHECKER_BYTES, executable: false, kind: 'metadata' };
    const manifestName = `${rootDirectory}/manifest.json`;
    const testReportFiles = request.output.includeTestReports === true
      ? request.lock.picks.map((pick) => testReportEntry(rootDirectory, pick.id, pickedTestReports.get(pick.id) ?? testReportForSteps(pick.id, [])))
      : [];
    rejectInputPathOverlaps(inputFiles, [lockName, manifestName, ...(platformEntry ? [platformName] : []), ...request.lock.picks.map((pick) => `${rootDirectory}/components/${pick.id}`), ...allSourceFiles.map((file) => file.name)]);
    ensureUniqueArchiveEntries(inputFiles, 'input_path_collision');
    const manifestFiles = [
      { path: lockName, size: lockBytes.length, sha256: digestBytes(lockBytes), executable: lockEntry.executable, kind: 'metadata', type: 'file' },
      ...(platformEntry ? [{ path: platformEntry.name, size: platformEntry.bytes.length, sha256: digestBytes(platformEntry.bytes), executable: platformEntry.executable, kind: 'metadata', type: 'file' }] : []),
      { path: checkerEntry.name, size: checkerEntry.bytes.length, sha256: digestBytes(checkerEntry.bytes), executable: checkerEntry.executable, kind: 'metadata', type: 'file' },
      ...allSourceFiles.map((file) => ({ path: file.name, size: file.bytes.length, sha256: digestBytes(file.bytes), executable: file.executable === true, component: file.component, kind: file.kind, type: file.type ?? 'file', ...(file.type === 'symlink' ? { target: file.linkTarget } : {}) })),
      ...inputFiles.map((file) => ({ path: file.name, size: file.bytes.length, sha256: digestBytes(file.bytes), executable: false, kind: 'input', type: 'file' })),
      ...testReportFiles.map((file) => ({ path: file.name, size: file.bytes.length, sha256: digestBytes(file.bytes), executable: false, component: file.component, kind: 'test-report', type: 'file' })),
    ].sort((left, right) => compareUtf16(left.path, right.path));
    const components = request.lock.picks.map((pick) => ({ pickId: pick.id, role: pick.role, kind: pick.kind, ...(pick.source.repository ? { repository: pick.source.repository } : {}), ...(pick.source.commit ? { commit: pick.source.commit } : {}), ...((pick.source.treeDigest ?? selectedSourceDigests.get(pick.id)) ? { sourceDigest: pick.source.treeDigest ?? selectedSourceDigests.get(pick.id) } : {}), ...(pick.source.subdirectory ? { subdirectory: pick.source.subdirectory } : {}), ...(pick.buildProfile ? { buildProfile: pick.buildProfile } : {}), outputRoots: pickedRoots.get(pick.id) ?? [`${rootDirectory}/components/${pick.id}`] }));
    const runtimeLimitations = request.output.mode === 'source'
      ? ['source-only bundle', 'dependencies are not installed', 'tests are not run']
      : [
        'runtime files are selected from declared output paths',
        'lock and request network policies apply only to composition and build commands; consumer network isolation is not enforced by this bundle',
        `runtime platform is ${buildFacts.facts.os}/${buildFacts.facts.architecture} with node ${buildFacts.facts.node}`,
        'tests run in the isolated build workspace; archive reopening does not rerun them',
      ];
    if (commands.length === 0 && request.output.mode !== 'source') runtimeLimitations.push('no consumer command was selected by a runProfile');
    if (request.output.mode === 'runtime-and-source') runtimeLimitations.push('source files are included alongside runtime files');
    const uniqueRequirements = (values) => [...new Map(values.map((value) => [canonicalJson(value), value])).values()].sort((left, right) => compareUtf16(canonicalJson(left), canonicalJson(right)));
    const manifestRequirements = { facts: uniqueRequirements(requirementFacts), needs: uniqueRequirements(requirementNeeds) };
    const uncheckedRequirements = uniqueRequirements(requirementUnchecked);
    if (uncheckedRequirements.length > 0) manifestRequirements.unchecked = uncheckedRequirements;
    const manifestBase = validateBundleManifest({ form: 'bitagent.composition.bundle/1', bundleId: `${request.lock.compositionId}-${lockDigest.slice(7, 23)}`, compositionId: request.lock.compositionId, family: request.lock.family, product: request.lock.product, ...(request.lock.title === undefined ? {} : { title: request.lock.title }), lockDigest, tool: toolInfo(), mode: request.output.mode, components, files: manifestFiles, entrypoints: entrypoints.sort((left, right) => compareUtf16(left.name, right.name)), commands, requirements: manifestRequirements, reproducibility: { mode: request.output.mode === 'source' ? 'portable-source' : 'host-runtime', deterministicArchive: true, sourceDateEpoch: request.build?.sourceDateEpoch ?? 0, environmentPinned: false, limitations: runtimeLimitations } });
    const readerReports = testReportFiles.map((file) => {
      const report = JSON.parse(file.bytes.toString('utf8'));
      const componentCommands = commands.filter((command) => command.component === report.pickId);
      const failedStep = report.steps?.find((step) => step.status === 'failed');
      const reason = report.status === 'skipped' && report.counts?.total === 0
        ? 'no test steps were executed'
        : (failedStep === undefined ? report.status : `${failedStep.operation} failed`);
      return {
        pickId: report.pickId,
        commands: componentCommands,
        runtime: request.output.mode === 'source'
          ? 'source-only'
          : `node ${buildFacts.facts.node} on ${buildFacts.facts.os}/${buildFacts.facts.architecture}`,
        counts: report.counts,
        testCounts: report.testCounts,
        status: report.status,
        reason,
      };
    });
    const readerName = `${rootDirectory}/README.md`;
    const readerBytes = Buffer.from(renderBundleReaderPage(manifestBase, { rootDirectory, reports: readerReports }), 'utf8');
    const readerEntry = { name: readerName, bytes: readerBytes, executable: false, kind: 'metadata' };
    const readerDescriptor = { path: readerName, size: readerBytes.length, sha256: digestBytes(readerBytes), executable: false, kind: 'metadata', type: 'file' };
    const manifest = validateBundleManifest({ ...manifestBase, files: [...manifestFiles, readerDescriptor].sort((left, right) => compareUtf16(left.path, right.path)) });
    const manifestBytes = bytesOf(manifest);
    const manifestEntry = { name: manifestName, bytes: manifestBytes, executable: false, kind: 'manifest' };
    ensureUniqueArchiveEntries([lockEntry, ...(platformEntry ? [platformEntry] : []), checkerEntry, ...allSourceFiles, ...inputFiles, ...testReportFiles, readerEntry, manifestEntry]);
    const zipBytes = archiveWriteZip([lockEntry, ...(platformEntry ? [platformEntry] : []), checkerEntry, ...allSourceFiles, ...inputFiles, ...testReportFiles, readerEntry, manifestEntry], request.build?.sourceDateEpoch ?? 0, { maxArchiveBytes: request.verification?.maxArchiveBytes });
    mkdirSync(path.dirname(archivePath), { recursive: true });
    temporary = `${archivePath}.tmp-${process.pid}-${Date.now()}`;
    extraction = mkdtempSync(path.join(os.tmpdir(), 'bitagent-compose-reopen-'));
    writeFileSync(temporary, zipBytes, { flag: 'wx' });
      verifyArchiveFile({ archivePath: temporary, into: extraction, expectedBundleDigest: digestBytes(zipBytes), expectedLockDigest: lockDigest, expectedManifestDigest: digestBytes(manifestBytes), expectedRootDirectory: request.output.rootDirectory, maxArchiveBytes: request.verification?.maxArchiveBytes });
    publishFile(temporary, archivePath);
    temporary = undefined;
    rmSync(extraction, { recursive: true, force: true });
    extraction = undefined;
    const finishedAt = new Date().toISOString();
    for (const workspace of workspaces) rmSync(workspace, { recursive: true, force: true });
    workspaces.length = 0;
    const result = validateBundleResult({ form: 'bitagent.composition.bundle-result/1', resultId: `${manifest.bundleId}-${requestDigest.slice(7, 19)}`, status: 'succeeded', startedAt, finishedAt, compositionId: request.lock.compositionId, lockDigest, requestDigest, tool: manifest.tool, archive: { path: archivePath, sha256: digestBytes(zipBytes), bytes: zipBytes.length, manifestDigest: digestBytes(manifestBytes) }, components: request.lock.picks.map((pick) => componentResult(pick, pickedFiles.get(pick.id) ?? [], pickedLifecycle.get(pick.id) ?? {}, pickedOutputEvidence.get(pick.id) ?? [])), diagnostics: [], environment: buildFacts, limitations: runtimeLimitations });
    writePublishedFile(resultPath, `${JSON.stringify(result, null, 2)}\n`);
    return { archivePath, resultPath, result, manifest, lockDigest, requestDigest };
  } catch (error) {
    // A failed compose must leave any previously published archive and result untouched.
    if (extraction) { try { rmSync(extraction, { recursive: true, force: true }); } catch { /* preserve original refusal */ } }
    if (temporary) { try { rmSync(temporary, { force: true }); } catch { /* preserve original refusal */ } }
    for (const workspace of workspaces) { try { rmSync(workspace, { recursive: true, force: true }); } catch { /* preserve the original refusal */ } }
    if (!resultPreviouslyPublished) try {
      const result = failedBundleResult(request, requestDigest, lockDigest, startedAt, error);
      writePublishedFile(resultPath, `${JSON.stringify(result, null, 2)}\n`);
      if (error && typeof error === 'object') {
        error.bundleResult = result;
        error.bundleResultPath = resultPath;
      }
    } catch { /* preserve the original refusal if diagnostics cannot be written */ }
    throw error;
  }
}

export { composeBundleDeclaration, extractBundleArchive, decomposeBundleArchive, genericBundleArchiveForm, BundleOperationError };
export { archiveWriteZip as writeZip, archiveParseZip as parseZip };
export { verifyMaterializedTree } from './repository/tree-verification.mjs';
