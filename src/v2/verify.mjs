import { createHash } from 'node:crypto';
import { canonicalJson } from '../data/json.mjs';
import { DataPackError } from '../core/registry.mjs';
import { bundleManifestV2Form } from './registry.mjs';
import { normalizeBundleSteps } from './steps.mjs';

const fail = (message) => { throw new DataPackError('manifest_invalid', message); };
const digestBytes = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const compareText = (left, right) => left < right ? -1 : left > right ? 1 : 0;
const safePath = (value) => {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/u.test(value) || value.split('/').some((part) => part === '' || part === '.' || part === '..')) fail(`unsafe v2 manifest path ${value}`);
  return value;
};

/** Verify v2 file descriptors against already-read entries without loading any producer kind. */
export function verifyBundleManifestV2(manifest, entries) {
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest) || manifest.form !== bundleManifestV2Form) fail('manifest.form must be bitspark.bundle-manifest/2');
  if (!/^sha256:[0-9a-f]{64}$/.test(manifest.root) || !/^sha256:[0-9a-f]{64}$/.test(manifest.lockDigest)) fail('manifest root and lockDigest must be sha256 digests');
  if (!Array.isArray(manifest.kinds) || !Array.isArray(manifest.files)) fail('manifest kinds and files must be arrays');
  const steps = normalizeBundleSteps(manifest.steps ?? []);
  const kinds = new Set(manifest.kinds.map((kind) => kind?.name));
  for (const step of steps) if (!kinds.has(step.kind)) fail(`manifest step kind is absent from manifest kinds: ${step.kind}`);
  const descriptors = new Map();
  let previous;
  for (const [index, descriptor] of manifest.files.entries()) {
    if (descriptor === null || typeof descriptor !== 'object' || descriptor.type === undefined) fail(`manifest.files[${index}] is invalid`);
    const path = safePath(descriptor.path);
    if (previous !== undefined && compareText(previous, path) >= 0) fail('manifest files must be sorted by path');
    previous = path;
    if (descriptors.has(path) || !Number.isSafeInteger(descriptor.size) || descriptor.size < 0 || !/^sha256:[0-9a-f]{64}$/.test(descriptor.sha256) || typeof descriptor.kind !== 'string' || typeof descriptor.executable !== 'boolean') fail(`manifest.files[${index}] is invalid`);
    if (descriptor.type !== 'file' && descriptor.type !== 'symlink') fail(`manifest.files[${index}].type is invalid`);
    if (descriptor.type === 'symlink' && typeof descriptor.target !== 'string') fail(`manifest.files[${index}].target is required`);
    descriptors.set(path, descriptor);
  }
  const actual = entries instanceof Map ? entries : new Map(Object.entries(entries ?? {}));
  if (actual.size !== descriptors.size) fail('manifest file set differs from supplied entries');
  for (const [path, descriptor] of descriptors) {
    const entry = actual.get(path);
    if (entry === undefined) fail(`manifest file is missing: ${path}`);
    const bytes = entry.bytes instanceof Uint8Array ? entry.bytes : Buffer.from(entry.bytes ?? []);
    if (bytes.length !== descriptor.size || digestBytes(bytes) !== descriptor.sha256 || (entry.type ?? 'file') !== descriptor.type || Boolean(entry.executable) !== descriptor.executable || (descriptor.type === 'symlink' && entry.target !== descriptor.target)) fail(`manifest file differs: ${path}`);
  }
  return Object.freeze(JSON.parse(canonicalJson(manifest)));
}

export const verifyTreeV2 = verifyBundleManifestV2;
