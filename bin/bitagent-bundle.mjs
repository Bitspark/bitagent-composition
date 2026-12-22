#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  auditReportForm,
  bundleManifestForm,
  bundleRequestForm,
  bundleResultForm,
  digestBundleRequest,
  digestLock,
  lockForm,
  parseJson,
  planComposition,
  validateAuditReport,
  validateBundleManifest,
  validateBundleRequest,
  validateBundleResult,
  validateLock,
} from '../src/data/model.mjs';
import { composeBundle, verifyArchiveFile } from '../src/providers/repository-composition.mjs';
import { verifyMaterializedTree } from '../src/providers/repository/tree-verification.mjs';
import { RegisteredDataPackRegistry } from '../src/v2/registry.mjs';
import { composeBundleV2Archive, verifyBundleV2Archive } from '../src/v2/archive.mjs';
import { verifyMaterializedTreeV2 } from '../src/v2/verify.mjs';
import { digestBytes, parseZip } from '../src/providers/zip-format.mjs';
import { loadDataPackExtension, registerDataPackExtension } from '../src/cli/extension-loader.mjs';

const EXIT = Object.freeze({
  ok: 0,
  schema: 2,
  identity_mismatch: 2,
  graph: 3,
  build: 4,
  output: 5,
  policy: 6,
  archive: 7,
  tree: 8,
  unavailable: 9,
});

const usage = `Usage:
  bitagent-bundle lock verify --file lock.json
  bitagent-bundle plan --options options.json
  bitagent-bundle compose --options options.json --sources sources.json --out directory
  bitagent-bundle verify --archive bundle.zip --into directory [--result result.json] [--request request.json]
  bitagent-bundle verify --tree directory
  bitagent-bundle verify --manifest manifest.json [--result result.json] [--request request.json]
  bitagent-bundle inspect --manifest manifest.json
  bitagent-bundle audit --config audit.json
  bitagent-bundle v2 pack compose --declaration declaration.json --extension consumer-extension.mjs [--output pack.json] [--lock lock.json] [--manifest manifest.json] [--archive bundle.zip] [--outputs outputs.json] [--inputs inputs.json] [--steps steps.json|name=kind,...]
  bitagent-bundle v2 pack decompose --declaration pack.json --extension consumer-extension.mjs [--output declaration.json]`;

function fail(code, message, details = undefined) {
  const result = { ok: false, code, message };
  if (details !== undefined) result.details = details;
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.stderr.write(`${message}\n`);
  process.exitCode = EXIT[code] ?? EXIT.policy;
}

function parseArgs(argv) {
  const positionals = [];
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') return { help: true, positionals, options };
    if (arg.startsWith('--')) {
      const name = arg.slice(2);
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`missing value for --${name}`);
      if (options[name] === undefined) options[name] = value;
      else options[name] = Array.isArray(options[name]) ? [...options[name], value] : [options[name], value];
      index += 1;
    } else {
      positionals.push(arg);
    }
  }
  return { help: false, positionals, options };
}

function validateOptions(positionals, options) {
  const [command, subcommand, action] = positionals;
  let allowed;
  if (command === 'lock' && subcommand === 'verify') allowed = ['file'];
  else if (command === 'plan') allowed = ['options'];
  else if (command === 'compose') allowed = ['options', 'sources', 'out'];
  else if (command === 'verify') allowed = ['tree', 'archive', 'into', 'result', 'request', 'expect-bundle-digest', 'expect-lock-digest', 'expect-manifest-digest', 'max-archive-bytes', 'manifest'];
  else if (command === 'inspect') allowed = ['manifest'];
  else if (command === 'audit') allowed = ['config'];
  else if (command === 'v2' && subcommand === 'pack' && (action === 'compose' || action === 'decompose')) allowed = action === 'compose' ? ['declaration', 'extension', 'output', 'lock', 'manifest', 'archive', 'files', 'outputs', 'inputs', 'steps'] : ['declaration', 'extension', 'output'];
  else if (command === 'v2' && (subcommand === 'compose' || subcommand === 'decompose')) allowed = subcommand === 'compose' ? ['declaration', 'extension', 'output', 'lock', 'manifest', 'archive', 'files', 'outputs', 'inputs', 'steps'] : ['declaration', 'extension', 'output'];
  else return;
  const accepted = new Set(allowed);
  for (const name of Object.keys(options)) if (!accepted.has(name)) throw Object.assign(new Error(`unknown option --${name}`), { code: 'schema' });
}

function readJson(file) {
  const resolved = path.resolve(file);
  return parseJson(readFileSync(resolved, 'utf8'), resolved);
}

function writeJson(file, value) {
  const resolved = path.resolve(file);
  mkdirSync(path.dirname(resolved), { recursive: true });
  writeFileSync(resolved, `${JSON.stringify(value)}\n`);
  return resolved;
}

/**
 * Read caller-owned archive files for the v2 CLI.  The file list is deliberately
 * data-only so a consumer can produce it without importing this package.  Each
 * item accepts `bytesBase64`, `bytes` (an octet array), `content` (UTF-8), or
 * `source` (a local file path), plus the archive path and optional kind/type.
 */
function readV2Files(file, role = 'output') {
  if (file === undefined) return [];
  const value = readJson(file);
  const entries = Array.isArray(value) ? value : value && Array.isArray(value.files) ? value.files : undefined;
  if (entries === undefined) throw Object.assign(new Error('v2 files must be an array or an object with a files array'), { code: 'schema' });
  return entries.map((entry, index) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry) || typeof entry.path !== 'string' || entry.path.trim() === '') {
      throw Object.assign(new Error(`files[${index}] must contain a non-empty path`), { code: 'schema' });
    }
    if (entry.role !== undefined && entry.role !== role) throw Object.assign(new Error(`files[${index}].role must be ${role}`), { code: 'schema' });
    if (!Array.isArray(entry.producer)) throw Object.assign(new Error(`files[${index}].producer must be a slot path`), { code: 'schema' });
    if (entry.origin === null || typeof entry.origin !== 'object' || Array.isArray(entry.origin)) throw Object.assign(new Error(`files[${index}].origin must be an origin record`), { code: 'schema' });
    let bytes;
    const isSymlink = entry.type === 'symlink';
    if (isSymlink && typeof entry.target === 'string' && entry.bytesBase64 === undefined && entry.bytes === undefined && entry.content === undefined && entry.source === undefined) {
      bytes = Buffer.from(entry.target, 'utf8');
    } else if (typeof entry.bytesBase64 === 'string') {
      bytes = Buffer.from(entry.bytesBase64, 'base64');
    } else if (Array.isArray(entry.bytes)) {
      if (entry.bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) throw Object.assign(new Error(`files[${index}].bytes must contain octets`), { code: 'schema' });
      bytes = Buffer.from(entry.bytes);
    } else if (typeof entry.content === 'string') {
      bytes = Buffer.from(entry.content, 'utf8');
    } else if (typeof entry.source === 'string' && entry.source.trim() !== '') {
      bytes = readFileSync(path.resolve(entry.source));
    } else {
      throw Object.assign(new Error(`files[${index}] must provide bytesBase64, bytes, content, or source`), { code: 'schema' });
    }
    if (isSymlink && typeof entry.target !== 'string') throw Object.assign(new Error(`files[${index}].target is required for a symlink`), { code: 'schema' });
    return Object.freeze({
      path: entry.path,
      bytes,
      role,
      ...(Array.isArray(entry.producer) ? { producer: entry.producer } : {}),
      ...(entry.origin === null || typeof entry.origin !== 'object' ? {} : { origin: entry.origin }),
      type: entry.type,
      executable: entry.executable === true,
      ...(entry.target === undefined ? {} : { target: entry.target }),
    });
  });
}

function v2ManifestFiles(files, declaration, role = 'output') {
  const producerKind = (producer) => {
    let node = declaration;
    for (let index = 0; index < producer.length; index += 2) node = node?.slots?.[producer[index]]?.[producer[index + 1]];
    if (node === undefined || producer.length % 2 !== 0) throw Object.assign(new Error('v2 file producer does not identify a declaration node'), { code: 'schema' });
    return node.kind;
  };
  return files.map((file) => ({
    path: file.path,
    size: file.bytes.length,
    sha256: digestBytes(file.bytes),
    kind: producerKind(file.producer),
    producer: { kind: producerKind(file.producer), path: file.producer },
    origin: file.origin,
    role,
    type: file.type === 'symlink' ? 'symlink' : 'file',
    executable: file.executable === true,
    ...(file.target === undefined ? {} : { target: file.target }),
  }));
}

/** Read ordered registered execution steps from JSON or name=kind CLI values. */
function readV2Steps(value) {
  if (value === undefined) return [];
  const values = Array.isArray(value) ? value : [value];
  if (values.length === 1 && typeof values[0] === 'string') {
    const candidate = values[0].trim();
    try {
      const parsed = readJson(candidate);
      if (Array.isArray(parsed)) return parsed;
      if (parsed && Array.isArray(parsed.steps)) return parsed.steps;
    } catch (error) {
      if (error?.code !== 'ENOENT' && !String(error?.message ?? '').includes('ENOENT')) throw error;
    }
  }
  const result = [];
  for (const raw of values.flatMap((item) => String(item).split(',')).map((item) => item.trim()).filter(Boolean)) {
    const separator = raw.indexOf('=');
    if (separator <= 0 || separator === raw.length - 1) throw Object.assign(new Error(`step must use name=kind: ${raw}`), { code: 'schema' });
    result.push({ name: raw.slice(0, separator), kind: raw.slice(separator + 1) });
  }
  return result;
}

/** Execute ordered consumer-owned step kinds before composing or publishing the bundle. */
async function executeV2Steps(registry, steps) {
  for (const [index, step] of steps.entries()) {
    if (step === null || typeof step !== 'object' || Array.isArray(step) || typeof step.name !== 'string' || step.name.trim() === '' || typeof step.kind !== 'string' || step.kind.trim() === '') {
      throw Object.assign(new Error(`steps[${index}] must contain non-empty name and kind`), { code: 'schema' });
    }
    await registry.compose({ form: 'bitspark.bundle-declaration/2', kind: step.kind, facts: [['name', step.name]], slots: {} });
  }
}

function errorCode(error, fallback = 'schema') {
  const code = String(error?.code ?? '');
  if (error?.name === 'DataPackRegistryError' && code !== '') return code;
  if (code === 'not-available-yet') return 'unavailable';
  if (code === 'source_selection_invalid') return 'schema';
  if (code === 'source_symlink') return 'output';
  if (code === 'bundle_digest_mismatch') return 'archive';
  if (code.includes('lock_digest')) return 'schema';
  if (code.includes('identity')) return 'identity_mismatch';
  if (code.includes('dependency') || code.includes('cycle') || code.includes('interface') || code.includes('role') || code.includes('source') || code.includes('commit') || code.includes('declaration')) return 'graph';
  if (code.includes('archive')) return 'archive';
  if (code.includes('tree')) return 'tree';
  if (code.includes('runtime_platform')) return 'archive';
  if (code.includes('policy') || code.includes('execution')) return 'policy';
  if (code.includes('output')) return 'output';
  if (code.includes('build') || code.includes('test')) return 'build';
  if (code !== '') return code;
  return fallback;
}

function requireOption(options, name) {
  if (typeof options[name] !== 'string' || options[name].trim() === '') throw new Error(`--${name} is required`);
  return options[name];
}

function runLockVerify(options) {
  const lock = validateLock(readJson(requireOption(options, 'file')));
  const lockDigest = digestLock(lock);
  if (lock.digest !== undefined && lock.digest !== lockDigest) throw Object.assign(new Error('embedded lock digest does not match the canonical digest'), { code: 'lock_digest_mismatch' });
  process.stdout.write(`${JSON.stringify({ ok: true, form: lockForm, lockDigest, compositionId: lock.compositionId, picks: lock.picks.length })}\n`);
}

function runPlan(options) {
  const request = validateBundleRequest(readJson(requireOption(options, 'options')));
  const plan = planComposition(request.lock);
  process.stdout.write(`${JSON.stringify({ ok: true, form: bundleRequestForm, lockDigest: digestLock(request.lock), plan })}\n`);
}

async function runCompose(options) {
  const request = validateBundleRequest(readJson(requireOption(options, 'options')));
  const sources = readJson(requireOption(options, 'sources'));
  try {
    const composed = await composeBundle({ request, sources, outDirectory: requireOption(options, 'out') });
    process.stdout.write(`${JSON.stringify(composed.result)}\n`);
  } catch (error) {
    if (!error?.bundleResult) throw error;
    process.stdout.write(`${JSON.stringify(error.bundleResult)}\n`);
    process.stderr.write(`${error.message}\n`);
    process.exitCode = EXIT[errorCode(error)] ?? EXIT.policy;
  }
}

function withForm(value, form) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw Object.assign(new Error('v2 registry returned an invalid pack'), { code: 'schema' });
  const slots = {};
  for (const [name, children] of Object.entries(value.slots ?? {})) slots[name] = children.map((child) => withForm(child, form));
  return { form, ...value, slots };
}

async function runV2Pack(operation, options) {
  const declarationFile = requireOption(options, 'declaration');
  const extensionValue = options.extension;
  const extensionFiles = (Array.isArray(extensionValue) ? extensionValue : [requireOption(options, 'extension')])
    .flatMap((value) => String(value).split(','))
    .map((item) => item.trim())
    .filter(Boolean);
  if (extensionFiles.length === 0) throw Object.assign(new Error('--extension is required'), { code: 'schema' });
  const extensions = [];
  for (const extensionFile of extensionFiles) extensions.push(await loadDataPackExtension(extensionFile, pathToFileURL(process.cwd() + path.sep).href));
  const capabilityBindings = extensions.flatMap((extension) => extension.capabilityBindings ?? []);
  const registry = new RegisteredDataPackRegistry({ capabilityBindings });
  try {
    for (const extension of extensions) await registerDataPackExtension(registry, extension);
    const input = readJson(declarationFile);
    if (operation === 'decompose') {
      const output = await registry.decompose(input);
      const result = withForm(output, 'bitspark.bundle-declaration/2');
      const encoded = `${JSON.stringify(result)}\n`;
      if (options.output !== undefined) writeJson(options.output, result);
      process.stdout.write(encoded);
      return;
    }

    if (options.files !== undefined && options.outputs !== undefined) throw Object.assign(new Error('provide --outputs or --files, not both'), { code: 'schema' });
    const files = readV2Files(options.outputs ?? options.files, 'output');
    const inputs = readV2Files(options.inputs, 'input');
    const steps = readV2Steps(options.steps ?? options.step);
    await executeV2Steps(registry, steps);
    const archivePath = options.archive === undefined ? undefined : path.resolve(options.archive);
    let materialized;
    let lock;
    let manifest;
    let archive;
    if (archivePath !== undefined) {
      const result = await composeBundleV2Archive({
        declaration: input,
        registry,
        files,
        inputs,
        steps,
        outDirectory: path.dirname(archivePath),
        archiveName: path.basename(archivePath),
      });
      materialized = result.materialized;
      lock = result.lock;
      manifest = result.manifest;
      archive = { path: result.archivePath, digest: result.bundleDigest, bytes: result.bytes };
    } else {
      materialized = await registry.compose(input);
      lock = registry.createLock(input);
      manifest = registry.createManifest({ root: materialized, lock, files: v2ManifestFiles(files, input, 'output'), inputs: v2ManifestFiles(inputs, input, 'input'), steps });
    }
    const pack = withForm(materialized, 'bitspark.bundle-materialized/2');
    if (options.output !== undefined) writeJson(options.output, pack);
    if (options.lock !== undefined) writeJson(options.lock, lock);
    if (options.manifest !== undefined) writeJson(options.manifest, manifest);
    const result = archive === undefined
      ? pack
      : { materialized: pack, lock, manifest, archive };
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    registry.close();
  }
}

function runVerify(options) {
  if (options.tree !== undefined) {
    if (options.archive !== undefined || options.manifest !== undefined) throw Object.assign(new Error('--tree cannot be combined with --archive or --manifest'), { code: 'tree_invalid' });
    const treePath = path.resolve(requireOption(options, 'tree'));
    if (existsSync(path.join(treePath, 'bundle-manifest.json'))) {
      const checked = verifyMaterializedTreeV2({ treePath });
      process.stdout.write(`${JSON.stringify({ ok: true, form: checked.form, files: checked.files, inputs: checked.inputs, root: checked.root })}\n`);
      return;
    }
    const checked = verifyMaterializedTree({ treePath });
    process.stdout.write(`${JSON.stringify({ ok: true, form: bundleManifestForm, bundleId: checked.manifest.bundleId, lockDigest: checked.manifest.lockDigest, files: checked.files, rootDirectory: checked.rootDirectory })}\n`);
    return;
  }
  if (options.archive !== undefined) {
    const archivePath = path.resolve(requireOption(options, 'archive'));
    let v2Metadata = false;
    try {
      const entries = parseZip(readFileSync(archivePath));
      const metadata = entries.find((entry) => entry.name === 'bundle-archive.json');
      if (metadata !== undefined && JSON.parse(metadata.bytes.toString('utf8')).form === 'bitspark.bundle-archive/2') {
        v2Metadata = true;
        const verified = verifyBundleV2Archive({ archivePath, into: options.into === undefined ? undefined : requireOption(options, 'into'), expectedBundleDigest: options['expect-bundle-digest'] });
        process.stdout.write(`${JSON.stringify({ ok: true, form: 'bitspark.bundle-archive/2', bundleDigest: verified.bundleDigest, files: verified.files.length, inputs: verified.inputs.length, ...(verified.into === undefined ? {} : { into: verified.into }) })}\n`);
        return;
      }
    } catch (error) {
      if (v2Metadata || error?.code === 'archive_invalid' || error?.code === 'tree_invalid') throw error;
    }
    const request = options.request === undefined ? undefined : validateBundleRequest(readJson(options.request));
    const verified = verifyArchiveFile({
      archivePath,
      into: requireOption(options, 'into'),
      expectedBundleDigest: options['expect-bundle-digest'],
      expectedLockDigest: options['expect-lock-digest'],
      expectedManifestDigest: options['expect-manifest-digest'],
      expectedRootDirectory: request?.output.rootDirectory,
      maxArchiveBytes: options['max-archive-bytes'] === undefined ? undefined : Number(options['max-archive-bytes']),
    });
    const result = options.result === undefined ? undefined : validateBundleResult(readJson(options.result));
    if (request !== undefined && digestLock(request.lock) !== verified.proof.lockDigest) throw Object.assign(new Error('bundle request lockDigest does not match archive lockDigest'), { code: 'identity_mismatch' });
    if (result !== undefined) {
      if (result.lockDigest !== verified.proof.lockDigest) throw Object.assign(new Error('bundle result lockDigest does not match archive lockDigest'), { code: 'identity_mismatch' });
      if (result.archive?.sha256 !== verified.proof.bundleDigest) throw Object.assign(new Error('bundle result archive digest does not match archive'), { code: 'identity_mismatch' });
    }
    process.stdout.write(`${JSON.stringify(verified.proof)}\n`);
    return;
  }
  const manifest = validateBundleManifest(readJson(requireOption(options, 'manifest')));
  const resultFile = options.result;
  const result = resultFile === undefined ? undefined : validateBundleResult(readJson(resultFile));
  const request = options.request === undefined ? undefined : validateBundleRequest(readJson(options.request));
  if (request !== undefined) {
    if (digestLock(request.lock) !== manifest.lockDigest) throw Object.assign(new Error('bundle request lockDigest does not match manifest lockDigest'), { code: 'identity_mismatch' });
    if (request.lock.compositionId !== manifest.compositionId) throw Object.assign(new Error('bundle request compositionId does not match manifest compositionId'), { code: 'identity_mismatch' });
  }
  const output = { ok: true, form: bundleManifestForm, bundleId: manifest.bundleId, lockDigest: manifest.lockDigest, files: manifest.files.length, components: manifest.components.length };
  if (result !== undefined) {
    if (result.lockDigest !== manifest.lockDigest) throw Object.assign(new Error('bundle result lockDigest does not match manifest lockDigest'), { code: 'identity_mismatch' });
    if (result.compositionId !== manifest.compositionId) throw Object.assign(new Error('bundle result compositionId does not match manifest compositionId'), { code: 'identity_mismatch' });
    if (request !== undefined && result.requestDigest !== digestBundleRequest(request)) throw Object.assign(new Error('bundle result requestDigest does not match request'), { code: 'identity_mismatch' });
    output.result = { form: bundleResultForm, resultId: result.resultId, status: result.status };
  }
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

function runInspect(options) {
  const manifest = validateBundleManifest(readJson(requireOption(options, 'manifest')));
  process.stdout.write(`${JSON.stringify({ ok: true, form: bundleManifestForm, bundleId: manifest.bundleId, compositionId: manifest.compositionId, family: manifest.family, product: manifest.product, mode: manifest.mode, lockDigest: manifest.lockDigest, components: manifest.components, entrypoints: manifest.entrypoints, reproducibility: manifest.reproducibility })}\n`);
}

function runAudit(options) {
  const report = validateAuditReport(readJson(requireOption(options, 'config')));
  process.stdout.write(`${JSON.stringify({ ok: true, form: auditReportForm, reportId: report.reportId, status: report.status, findings: report.findings.length, limitations: report.limitations.length })}\n`);
}

try {
  const { help, positionals, options } = parseArgs(process.argv.slice(2));
  if (!help) validateOptions(positionals, options);
  if (help || positionals.length === 0) {
    process.stdout.write(`${usage}\n`);
    if (!help) process.exitCode = EXIT.schema;
  } else {
    const [command, subcommand, action] = positionals;
    if (command === 'lock' && subcommand === 'verify') runLockVerify(options);
    else if (command === 'plan') runPlan(options);
    else if (command === 'compose') await runCompose(options);
    else if (command === 'verify') runVerify(options);
    else if (command === 'inspect') runInspect(options);
    else if (command === 'audit') runAudit(options);
    else if (command === 'v2' && subcommand === 'pack' && (action === 'compose' || action === 'decompose')) await runV2Pack(action, options);
    else if (command === 'v2' && (subcommand === 'compose' || subcommand === 'decompose')) await runV2Pack(subcommand, options);
    else throw new Error(`unknown command: ${positionals.join(' ')}`);
  }
} catch (error) {
  fail(errorCode(error), error instanceof Error ? error.message : String(error));
}
