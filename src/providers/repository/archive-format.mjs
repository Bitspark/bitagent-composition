import { parseJson } from '../../data/json.mjs';
import { bundleManifestForm, lockForm, digestLock, validateBundleManifest, validateLock } from '../../data/composition/model.mjs';
import { BundleOperationError, genericBundleArchiveForm, bytesOf, asArchivePath, digestBytes, readArchiveBytes, extractEntries, writeZip, parseZip, archiveLimits, safeArchivePath, safeSymlinkTarget } from '../zip-format.mjs';
import { fail } from '../archive-errors.mjs';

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
    if (file.size !== entry.bytes.length || file.sha256 !== digestBytes(entry.bytes) || fileType !== entry.type || file.executable !== entry.executable || (fileType === 'symlink' && file.target !== entry.linkTarget)) fail('archive_invalid', `archive file does not match manifest ${entry.name}`);
  }
  for (const file of manifest.files) if (!entries.some((entry) => entry.name === file.path)) fail('archive_invalid', `manifest file is missing from archive ${file.path}`);
  for (const entrypoint of manifest.entrypoints) if (!entries.some((entry) => entry.name === entrypoint.path)) fail('archive_invalid', `entrypoint is missing from archive ${entrypoint.path}`);
  for (const command of manifest.commands ?? []) {
    const cwd = command.cwd.replace(/\/$/, '');
    if (rootDirectory && cwd !== rootDirectory && !cwd.startsWith(`${rootDirectory}/`)) fail('archive_invalid', `command working directory escapes the bundle root ${command.cwd}`);
    if (!entries.some((entry) => entry.name === cwd || entry.name.startsWith(`${cwd}/`))) fail('archive_invalid', `command working directory is missing from archive ${command.cwd}`);
  }
  return { manifest, lock, manifestEntry, lockEntry, rootDirectory, manifestDigest, lockDigest };
}

export { genericBundleArchiveForm, BundleOperationError, writeZip, parseZip, archiveLimits, safeArchivePath, safeSymlinkTarget, readArchiveBytes, verifyArchiveEntries, extractEntries, digestBytes, bytesOf };
