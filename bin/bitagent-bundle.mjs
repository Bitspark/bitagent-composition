#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import path from 'node:path';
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
} from '../src/phase1.mjs';

const EXIT = Object.freeze({
  ok: 0,
  schema: 2,
  identity_mismatch: 2,
  graph: 3,
  build: 4,
  output: 5,
  policy: 6,
  archive: 7,
});

const usage = `Usage:
  bitagent-bundle lock verify --file lock.json
  bitagent-bundle plan --options options.json
  bitagent-bundle compose --options options.json
  bitagent-bundle verify --manifest manifest.json [--result result.json] [--request request.json]
  bitagent-bundle inspect --manifest manifest.json
  bitagent-bundle audit --config audit.json`;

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
      options[name] = value;
      index += 1;
    } else {
      positionals.push(arg);
    }
  }
  return { help: false, positionals, options };
}

function readJson(file) {
  const resolved = path.resolve(file);
  return parseJson(readFileSync(resolved, 'utf8'), resolved);
}

function errorCode(error, fallback = 'schema') {
  const code = String(error?.code ?? '');
  if (code.includes('lock_digest')) return 'schema';
  if (code.includes('identity')) return 'identity_mismatch';
  if (code.includes('dependency') || code.includes('cycle') || code.includes('interface') || code.includes('role') || code.includes('source') || code.includes('commit')) return 'graph';
  if (code.includes('archive')) return 'archive';
  if (code.includes('policy') || code.includes('execution')) return 'policy';
  if (code.includes('output')) return 'output';
  if (code.includes('build') || code.includes('test')) return 'build';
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

function runCompose(options) {
  const request = validateBundleRequest(readJson(requireOption(options, 'options')));
  fail('policy', 'compose is not available in Phase 1. Pure planning is available through plan.', { form: bundleRequestForm, compositionId: request.lock.compositionId, lockDigest: digestLock(request.lock) });
}

function runVerify(options) {
  if (options.archive !== undefined) {
    fail('policy', 'archive verification is not available in Phase 1. Use --manifest and --result for pure validation.');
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
  if (help || positionals.length === 0) {
    process.stdout.write(`${usage}\n`);
    if (!help) process.exitCode = EXIT.schema;
  } else {
    const [command, subcommand] = positionals;
    if (command === 'lock' && subcommand === 'verify') runLockVerify(options);
    else if (command === 'plan') runPlan(options);
    else if (command === 'compose') runCompose(options);
    else if (command === 'verify') runVerify(options);
    else if (command === 'inspect') runInspect(options);
    else if (command === 'audit') runAudit(options);
    else throw new Error(`unknown command: ${positionals.join(' ')}`);
  }
} catch (error) {
  fail(errorCode(error), error instanceof Error ? error.message : String(error));
}
