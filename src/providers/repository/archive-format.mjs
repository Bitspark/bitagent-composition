import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, lstatSync, readFileSync, writeFileSync, symlinkSync, chmodSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  bundleManifestForm, lockForm, canonicalJson, digestLock, parseJson,
  validateBundleManifest, validateLock,
} from '../../data/model.mjs';

const ZIP_LOCAL = 0x04034b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_END = 0x06054b50;
export const genericBundleArchiveForm = 'bitspark.bundle-archive/1';
const ZIP32_MAX = 0xFFFFFFFF;
const ZIP32_ENTRY_MAX = 0xFFFF;
const DEFAULT_ARCHIVE_LIMITS = Object.freeze({ maxArchiveBytes: 512 * 1024 * 1024, maxEntries: ZIP32_ENTRY_MAX, maxEntryBytes: 256 * 1024 * 1024, maxTotalBytes: 512 * 1024 * 1024, maxPathBytes: 4096 });
export class BundleOperationError extends Error { constructor(code, message, details = undefined) { super(message); this.name = 'BundleOperationError'; this.code = code; if (details !== undefined) this.details = details; } }
const fail = (code, message, details = undefined) => { throw new BundleOperationError(code, message, details); };
const digestBytes = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const bytesOf = (value) => Buffer.from(canonicalJson(value), 'utf8');
const compareUtf16 = (left, right) => left < right ? -1 : left > right ? 1 : 0;
const slash = (value) => value.split(path.sep).join('/').replaceAll('\\', '/');
const asArchivePath = (value) => slash(value).replace(/^\.\//, '');
function archiveLimits(options = {}) { if (options === null || typeof options !== 'object') fail('archive_invalid', 'archive limits must be an object'); const limits = { ...DEFAULT_ARCHIVE_LIMITS }; for (const name of Object.keys(DEFAULT_ARCHIVE_LIMITS)) { if (options[name] === undefined) continue; const value = options[name]; if (!Number.isSafeInteger(value) || value <= 0) fail('archive_invalid', `${name} must be a positive integer`); limits[name] = value; } if (limits.maxEntries > ZIP32_ENTRY_MAX || limits.maxArchiveBytes > ZIP32_MAX || limits.maxEntryBytes > ZIP32_MAX || limits.maxTotalBytes > ZIP32_MAX) fail('archive_invalid', 'archive limits exceed ZIP32 limits'); return limits; }
function safeArchivePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\\0') || value.includes('\\\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) fail('archive_path_invalid', `unsafe archive path ${value}`);
  const parts = value.split('/');
  if (parts.some((part) => part.length === 0 || part === '.' || part === '..')) fail('archive_path_invalid', `unsafe archive path ${value}`);
  return value;
}
function safeSymlinkTarget(value, field = 'runtime symlink target') {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\\0') || value.includes('\\\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) fail('runtime_symlink', 'symlink target must be a non-empty relative POSIX path');
  return value;
}
function readArchiveBytes(archivePath, maxArchiveBytes) { const bytes = readFileSync(archivePath); if (bytes.length > (maxArchiveBytes ?? DEFAULT_ARCHIVE_LIMITS.maxArchiveBytes)) fail('archive_invalid', 'archive exceeds the configured size limit'); return bytes; }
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

export function writeZip(entries, sourceDateEpoch = 0, options = {}) {
  const limits = archiveLimits(options);
  const ordered = [...entries].sort((left, right) => compareUtf16(left.name, right.name));
  if (ordered.length > limits.maxEntries) fail('archive_invalid', `archive has ${ordered.length} entries, exceeding ${limits.maxEntries}`);
  const names = new Set();
  const date = dosDateTime(sourceDateEpoch);
  const local = [];
  const central = [];
  let offset = 0;
  let totalBytes = 0;
  for (const entry of ordered) {
    safeArchivePath(entry.name);
    if (names.has(entry.name)) fail('archive_invalid', `archive contains duplicate entry ${entry.name}`);
    names.add(entry.name);
    const name = Buffer.from(entry.name, 'utf8');
    if (name.length > limits.maxPathBytes || name.length > ZIP32_ENTRY_MAX) fail('archive_invalid', `archive entry path exceeds the configured limit: ${entry.name}`);
    const data = Buffer.from(entry.bytes);
    if (data.length > limits.maxEntryBytes || data.length > ZIP32_MAX) fail('archive_invalid', `archive entry ${entry.name} exceeds the configured size limit`);
    const type = entry.type ?? 'file';
    if (type !== 'file' && type !== 'symlink') fail('archive_invalid', `archive entry ${entry.name} has an unknown type`);
    if (type === 'symlink') safeSymlinkTarget(entry.linkTarget ?? data.toString('utf8'), `archive entry ${entry.name} symlink target`);
    const crc = crc32(data);
    const header = Buffer.alloc(30 + name.length);
    header.writeUInt32LE(ZIP_LOCAL, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6); header.writeUInt16LE(0, 8); header.writeUInt16LE(date.time, 10); header.writeUInt16LE(date.date, 12); header.writeUInt32LE(crc, 14); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(name.length, 26); header.writeUInt16LE(0, 28); name.copy(header, 30);
    local.push(header, data);
    const centralHeader = Buffer.alloc(46 + name.length);
    centralHeader.writeUInt32LE(ZIP_CENTRAL, 0); centralHeader.writeUInt16LE(type === 'symlink' ? 0x0314 : 20, 4); centralHeader.writeUInt16LE(20, 6); centralHeader.writeUInt16LE(0x800, 8); centralHeader.writeUInt16LE(0, 10); centralHeader.writeUInt16LE(date.time, 12); centralHeader.writeUInt16LE(date.date, 14); centralHeader.writeUInt32LE(crc, 16); centralHeader.writeUInt32LE(data.length, 20); centralHeader.writeUInt32LE(data.length, 24); centralHeader.writeUInt16LE(name.length, 28); centralHeader.writeUInt16LE(0, 30); centralHeader.writeUInt16LE(0, 32); centralHeader.writeUInt16LE(0, 34); centralHeader.writeUInt16LE(0, 36); centralHeader.writeUInt32LE(((type === 'symlink' ? 0o120777 : (entry.executable ? 0o100755 : 0o100644)) << 16) >>> 0, 38); centralHeader.writeUInt32LE(offset, 42); name.copy(centralHeader, 46);
    central.push(centralHeader);
    offset += header.length + data.length;
    totalBytes += data.length;
    if (totalBytes > limits.maxTotalBytes || offset > ZIP32_MAX) fail('archive_invalid', 'archive exceeds ZIP32 size limits');
  }
  const centralBytes = Buffer.concat(central);
  if (centralBytes.length > ZIP32_MAX || offset + centralBytes.length + 22 > limits.maxArchiveBytes || offset + centralBytes.length > ZIP32_MAX) fail('archive_invalid', 'archive exceeds ZIP32 size limits');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(ZIP_END, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6); end.writeUInt16LE(ordered.length, 8); end.writeUInt16LE(ordered.length, 10); end.writeUInt32LE(centralBytes.length, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(0, 20);
  const archive = Buffer.concat([...local, centralBytes, end]);
  if (archive.length > limits.maxArchiveBytes) fail('archive_invalid', 'archive exceeds the configured size limit');
  return archive;
}

export function parseZip(bytes, options = {}) {
  try {
    return parseZipUnchecked(bytes, options);
  } catch (error) {
    if (error instanceof BundleOperationError) throw error;
    fail('archive_invalid', `archive is malformed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

function parseZipUnchecked(bytes, options = {}) {
  const limits = archiveLimits(options);
  if (!Buffer.isBuffer(bytes)) bytes = Buffer.from(bytes);
  if (bytes.length > limits.maxArchiveBytes) fail('archive_invalid', `archive exceeds ${limits.maxArchiveBytes} bytes`);
  if (bytes.length < 22) fail('archive_invalid', 'archive is shorter than its end record');
  let endOffset = -1;
  for (let index = bytes.length - 22; index >= 0; index -= 1) if (bytes.readUInt32LE(index) === ZIP_END) { endOffset = index; break; }
  if (endOffset < 0) fail('archive_invalid', 'archive has no end record');
  const count = bytes.readUInt16LE(endOffset + 10);
  const centralSize = bytes.readUInt32LE(endOffset + 12);
  const centralOffset = bytes.readUInt32LE(endOffset + 16);
  if (count > limits.maxEntries) fail('archive_invalid', `archive has ${count} entries, exceeding ${limits.maxEntries}`);
  if (centralOffset + centralSize > bytes.length) fail('archive_invalid', 'archive central directory is outside the file');
  if (centralOffset + centralSize !== endOffset) fail('archive_invalid', 'archive central directory does not end at the end record');
  const entries = [];
  const localRanges = [];
  let totalBytes = 0;
  let cursor = centralOffset;
  for (let index = 0; index < count; index += 1) {
    if (cursor < centralOffset || cursor + 46 > centralOffset + centralSize) fail('archive_invalid', 'archive central directory is truncated');
    if (bytes.readUInt32LE(cursor) !== ZIP_CENTRAL) fail('archive_invalid', 'archive central directory is malformed');
    const flags = bytes.readUInt16LE(cursor + 8); const method = bytes.readUInt16LE(cursor + 10); const crc = bytes.readUInt32LE(cursor + 16); const compressedSize = bytes.readUInt32LE(cursor + 20); const size = bytes.readUInt32LE(cursor + 24); const nameLength = bytes.readUInt16LE(cursor + 28); const extraLength = bytes.readUInt16LE(cursor + 30); const commentLength = bytes.readUInt16LE(cursor + 32); const diskNumberStart = bytes.readUInt16LE(cursor + 34); const internalAttributes = bytes.readUInt16LE(cursor + 36); const externalAttributes = bytes.readUInt32LE(cursor + 38); const localOffset = bytes.readUInt32LE(cursor + 42);
    if (nameLength > limits.maxPathBytes) fail('archive_invalid', 'archive entry path exceeds the configured limit');
    const centralEnd = cursor + 46 + nameLength + extraLength + commentLength;
    if (centralEnd > centralOffset + centralSize) fail('archive_invalid', 'archive central record exceeds the central directory');
    if (size > limits.maxEntryBytes || totalBytes + size > limits.maxTotalBytes) fail('archive_invalid', 'archive exceeds entry or total size limits');
    const name = bytes.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    safeArchivePath(name);
    if (flags & 1 || method !== 0 || compressedSize !== size) fail('archive_invalid', `archive entry ${name} is compressed or encrypted`);
    if (localOffset + 30 > centralOffset) fail('archive_invalid', `archive entry ${name} local header is outside the data region`);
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
    if (localOffset + 30 + localNameLength + localExtraLength > centralOffset) fail('archive_invalid', `archive entry ${name} local header exceeds the data region`);
    const localName = bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength).toString('utf8');
    const centralVersionMade = bytes.readUInt16LE(cursor + 4);
    const centralVersionNeeded = bytes.readUInt16LE(cursor + 6);
    const unixMode = externalAttributes >>> 16;
    const unixType = unixMode & 0xF000;
    if (unixType !== 0x8000 && unixType !== 0xA000) fail('archive_invalid', `archive entry ${name} has an unsupported Unix file mode`);
    const type = unixType === 0xA000 ? 'symlink' : 'file';
    const expectedVersionMade = type === 'symlink' ? 0x0314 : 20;
    if (localVersion !== 20 || centralVersionMade !== expectedVersionMade || centralVersionNeeded !== 20 || localFlags !== 0x800 || flags !== 0x800 || localMethod !== method || method !== 0 || localTime !== bytes.readUInt16LE(cursor + 12) || localDate !== bytes.readUInt16LE(cursor + 14) || localCrc !== crc || localCompressedSize !== compressedSize || localSize !== size || localName !== name || localExtraLength !== 0 || extraLength !== 0 || commentLength !== 0 || diskNumberStart !== 0 || internalAttributes !== 0 || (externalAttributes & 0xFFFF) !== 0) fail('archive_invalid', `archive entry ${name} is not in the canonical ZIP form`);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataOffset + size;
    if (dataEnd > centralOffset || dataEnd > bytes.length) fail('archive_invalid', `archive entry ${name} data exceeds the data region`);
    for (const [rangeStart, rangeEnd] of localRanges) if (localOffset < rangeEnd && dataEnd > rangeStart) fail('archive_invalid', `archive entry ${name} overlaps another local record`);
    localRanges.push([localOffset, dataEnd]);
    const data = bytes.subarray(dataOffset, dataOffset + size);
    if (data.length !== size || crc32(data) !== crc) fail('archive_invalid', `archive entry ${name} failed its CRC`);
    const entryBytes = Buffer.from(data);
    if (type === 'symlink') safeSymlinkTarget(entryBytes.toString('utf8'), `archive entry ${name} symlink target`);
    entries.push({ name, bytes: entryBytes, type, linkTarget: type === 'symlink' ? entryBytes.toString('utf8') : undefined, executable: type === 'file' && (unixMode & 0o111) !== 0 });
    totalBytes += size;
    cursor = centralEnd;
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
    const fileType = file.type ?? 'file';
    if (file.size !== entry.bytes.length || file.sha256 !== digestBytes(entry.bytes) || fileType !== entry.type || (fileType === 'symlink' && file.target !== entry.linkTarget)) fail('archive_invalid', `archive file does not match manifest ${entry.name}`);
  }
  for (const file of manifest.files) if (!entries.some((entry) => entry.name === file.path)) fail('archive_invalid', `manifest file is missing from archive ${file.path}`);
  for (const entrypoint of manifest.entrypoints) if (!entries.some((entry) => entry.name === entrypoint.path)) fail('archive_invalid', `entrypoint is missing from archive ${entrypoint.path}`);
  return { manifest, lock, manifestEntry, lockEntry, rootDirectory, manifestDigest, lockDigest };
}

function extractEntries(entries, into) {
  if (existsSync(into)) {
    const rootEntry = lstatSync(into);
    if (rootEntry.isSymbolicLink() || !rootEntry.isDirectory()) fail('archive_path_invalid', `extraction folder is not a regular directory: ${into}`);
  } else mkdirSync(into, { recursive: true });
  if (readdirSync(into).length !== 0) fail('archive_invalid', `extraction folder is not empty: ${into}`);
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const symlinkNames = new Set(entries.filter((entry) => entry.type === 'symlink').map((entry) => entry.name));
  for (const entry of entries) {
    const segments = entry.name.split('/');
    for (let index = 1; index < segments.length; index += 1) {
      if (symlinkNames.has(segments.slice(0, index).join('/'))) fail('archive_invalid', `archive entry is nested below a symbolic link: ${entry.name}`);
    }
  }
  const directoryState = new Map();
  const isDirectory = (name, stack = new Set()) => {
    if (directoryState.has(name)) return directoryState.get(name);
    if (stack.has(name)) fail('archive_invalid', `archive contains a symbolic-link cycle at ${name}`);
    const entry = byName.get(name);
    if (entry === undefined) {
      const directory = entries.some((candidate) => candidate.name.startsWith(`${name}/`));
      if (!directory) fail('archive_invalid', `archive symlink target is missing: ${name}`);
      directoryState.set(name, true);
      return true;
    }
    if (entry.type !== 'symlink') {
      directoryState.set(name, false);
      return false;
    }
    const targetPath = path.posix.normalize(path.posix.join(path.posix.dirname(name), entry.linkTarget));
    if (targetPath === '..' || targetPath.startsWith('../')) fail('archive_path_invalid', `archive symlink escapes extraction folder: ${entry.name}`);
    const result = isDirectory(targetPath, new Set([...stack, name]));
    directoryState.set(name, result);
    return result;
  };
  const ordered = [...entries].sort((left, right) => (left.type === 'symlink' ? 1 : 0) - (right.type === 'symlink' ? 1 : 0));
  for (const entry of ordered) {
    const destination = path.resolve(into, ...entry.name.split('/'));
    const relative = path.relative(into, destination);
    if (relative === '' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) fail('archive_path_invalid', `archive entry escapes extraction folder: ${entry.name}`);
    mkdirSync(path.dirname(destination), { recursive: true });
    if (entry.type === 'symlink') {
      safeSymlinkTarget(entry.linkTarget, `archive entry ${entry.name} symlink target`);
      const targetPath = path.posix.normalize(path.posix.join(path.posix.dirname(entry.name), entry.linkTarget));
      if (targetPath === '..' || targetPath.startsWith('../')) fail('archive_path_invalid', `archive symlink escapes extraction folder: ${entry.name}`);
      const targetIsDirectory = isDirectory(targetPath);
      try { symlinkSync(entry.linkTarget, destination, targetIsDirectory ? 'dir' : 'file'); } catch (error) { fail('archive_path_invalid', `archive symlink could not be created at ${entry.name}: ${error?.message ?? String(error)}`, { cause: error }); }
    } else {
      writeFileSync(destination, entry.bytes, { flag: 'wx' });
      if (entry.executable) chmodSync(destination, 0o755);
    }
  }
}

export { archiveLimits, safeArchivePath, safeSymlinkTarget, readArchiveBytes, verifyArchiveEntries, extractEntries };