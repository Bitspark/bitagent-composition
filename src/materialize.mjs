import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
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
    if (!existsSync(source.root) || !statSync(source.root).isDirectory()) fail('source_invalid', `source root is not a directory: ${source.root}`);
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
  validateRepositoryTargets(readJsonFile(targetsFile));
  // The repository declaration owns a domain role. The lock role is the composition's slot identity, so equal text is
  // neither required nor meaningful for compatibility.
  return { role, targets: readJsonFile(targetsFile) };
}

function collectTrackedFiles(root, pickId, rootDirectory) {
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
    const name = `${asArchivePath(rootDirectory)}/components/${pickId}/${relative}`;
    files.push({ name, relative, bytes, executable: mode === '100755', kind: 'source', component: pickId });
  }
  files.sort((left, right) => compareUtf16(left.name, right.name));
  return files;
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
  try { facts.npm = execFileSync('npm', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch { /* npm is not required for source-only materialization */ }
  return { form: machineFactValuesForm, facts };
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
  return { manifest, lock, manifestEntry, lockEntry, rootDirectory, manifestDigest, lockDigest };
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
  const proof = validateVerifiedBundle({ form: verifiedBundleForm, bundleId: checked.manifest.bundleId, bundleDigest: digestBytes(bytes), lockDigest: checked.lockDigest, manifestDigest: checked.manifestDigest, entrypoints: checked.manifest.entrypoints });
  return { proof, manifest: checked.manifest, lock: checked.lock, archivePath: archive, into: destination, bytes: bytes.length };
}

function componentResult(pick, files) {
  return { pickId: pick.id, role: pick.role, source: { ...(pick.source.repository ? { repository: pick.source.repository } : {}), ...(pick.source.commit ? { commit: pick.source.commit } : {}), ...(pick.source.treeDigest ? { treeDigest: pick.source.treeDigest } : {}) }, status: 'succeeded', outputs: files.filter((file) => file.component === pick.id).map((file) => ({ name: file.relative, path: file.name, sha256: digestBytes(file.bytes), bytes: file.bytes.length, present: true })) };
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
    limitations: ['no archive was published', 'the composition step does not install dependencies or run tests'],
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
  try {
    const sources = validateCompositionSources(sourcesValue);
    const { roots } = validateSourceRoots(request, sources);
    if (request.output.mode !== 'source') fail('not-available-yet', 'only source mode is available');
    if (request.build?.installDependencies || request.build?.runTests) fail('not-available-yet', 'compose does not install dependencies or run tests');
    if (request.build?.cleanCheckout === false) fail('not-available-yet', 'compose requires cleanCheckout to remain enabled');
    if (request.verification?.verifyGitCommit === false) fail('not-available-yet', 'compose requires verifyGitCommit to remain enabled');
    if (request.execution?.network && request.execution.network !== 'off') fail('not-available-yet', 'compose requires network off');
    planComposition(request.lock);
    const pickedFiles = new Map();
    for (const pick of request.lock.picks) {
      const root = roots.get(pick.id);
      if (pick.source.type !== 'git') fail('source_invalid', `compose does not materialize artifact pick ${pick.id}`);
      const actualCommit = gitHead(root);
      if (request.verification?.verifyGitCommit !== false && actualCommit !== pick.source.commit) fail('source_commit_mismatch', `pick ${pick.id} is at ${actualCommit}, expected ${pick.source.commit}`);
      if (request.build?.cleanCheckout !== false && git(root, ['status', '--porcelain', '--untracked-files=all']).trim() !== '') fail('source_dirty', `pick ${pick.id} has a dirty work tree`);
      validateDeclarations(root, pick);
      const files = collectTrackedFiles(root, pick.id, request.output.rootDirectory);
      if (request.verification?.verifyTreeDigest && pick.source.treeDigest && treeDigest(files) !== pick.source.treeDigest) fail('source_tree_mismatch', `pick ${pick.id} tree digest differs from the lock`);
      pickedFiles.set(pick.id, files);
    }
    const allSourceFiles = [...pickedFiles.values()].flat().sort((left, right) => compareUtf16(left.name, right.name));
    const rootDirectory = asArchivePath(request.output.rootDirectory);
    const lockBytes = bytesOf(request.lock);
    const lockName = `${rootDirectory}/lock.json`;
    const lockEntry = { name: lockName, bytes: lockBytes, executable: false, kind: 'metadata' };
    const manifestFiles = [{ path: lockName, size: lockBytes.length, sha256: digestBytes(lockBytes), kind: 'metadata' }, ...allSourceFiles.map((file) => ({ path: file.name, size: file.bytes.length, sha256: digestBytes(file.bytes), component: file.component, kind: file.kind }))].sort((left, right) => compareUtf16(left.path, right.path));
    const components = request.lock.picks.map((pick) => ({ pickId: pick.id, role: pick.role, kind: pick.kind, ...(pick.source.repository ? { repository: pick.source.repository } : {}), ...(pick.source.commit ? { commit: pick.source.commit } : {}), ...(pick.source.treeDigest ? { sourceDigest: pick.source.treeDigest } : {}), ...(pick.buildProfile ? { buildProfile: pick.buildProfile } : {}), outputRoots: [`${rootDirectory}/components/${pick.id}`] }));
    const manifest = validateBundleManifest({ form: 'bitagent.composition.bundle/1', bundleId: `${request.lock.compositionId}-${lockDigest.slice(7, 23)}`, compositionId: request.lock.compositionId, family: request.lock.family, product: request.lock.product, lockDigest, tool: toolInfo(), mode: request.output.mode, components, files: manifestFiles, entrypoints: [], reproducibility: { deterministicArchive: true, sourceDateEpoch: request.build?.sourceDateEpoch ?? 0, environmentPinned: true, limitations: ['source-only bundle', 'dependencies are not installed', 'tests are not run'] } });
    const manifestBytes = bytesOf(manifest);
    const manifestEntry = { name: `${rootDirectory}/manifest.json`, bytes: manifestBytes, executable: false, kind: 'manifest' };
    const zipBytes = writeZip([lockEntry, ...allSourceFiles, manifestEntry], request.build?.sourceDateEpoch ?? 0);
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
    const result = validateBundleResult({ form: 'bitagent.composition.bundle-result/1', resultId: `${manifest.bundleId}-${requestDigest.slice(7, 19)}`, status: 'succeeded', startedAt, finishedAt, compositionId: request.lock.compositionId, lockDigest, requestDigest, tool: manifest.tool, archive: { path: archivePath, sha256: digestBytes(zipBytes), bytes: zipBytes.length, manifestDigest: digestBytes(manifestBytes) }, components: request.lock.picks.map((pick) => componentResult(pick, pickedFiles.get(pick.id) ?? [])), diagnostics: [], environment: machineFacts(), limitations: ['source-only bundle', 'the composition step does not install dependencies or run tests'] });
    writeFileSync(resultPath, `${JSON.stringify(result, null, 2)}\n`);
    return { archivePath, resultPath, result, manifest, lockDigest, requestDigest };
  } catch (error) {
    // A failed compose must not leave a stale or partial archive under the requested name.
    if (extraction) { try { rmSync(extraction, { recursive: true, force: true }); } catch { /* preserve original refusal */ } }
    if (temporary) { try { rmSync(temporary, { force: true }); } catch { /* preserve original refusal */ } }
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

