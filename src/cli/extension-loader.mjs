import { pathToFileURL } from 'node:url';
import path from 'node:path';

export const dataPackExtensionForm = 'bitspark.composition.extension/2';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (message) => { throw Object.assign(new Error(message), { code: 'extension_invalid' }); };

function assertText(value, field) {
  if (typeof value !== 'string' || value.trim() === '') fail(`${field} must be a non-empty string`);
  return value;
}

function validateDigest(value, field) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(value)) fail(`${field} must be a sha256 digest`);
  return value;
}

/** Validate a consumer-owned extension descriptor without invoking it. */
export function validateDataPackExtension(value) {
  if (!isRecord(value)) fail('extension must be an object');
  if (value.form !== dataPackExtensionForm) fail(`extension.form must be ${dataPackExtensionForm}`);
  const name = assertText(value.name, 'extension.name');
  const version = assertText(value.version, 'extension.version');
  validateDigest(value.digest, 'extension.digest');
  if (typeof value.register !== 'function') fail('extension.register must be a function');
  const kinds = value.kinds === undefined ? [] : value.kinds;
  if (!Array.isArray(kinds)) fail('extension.kinds must be an array');
  const normalizedKinds = kinds.map((item, index) => {
    if (!isRecord(item)) fail(`extension.kinds[${index}] must be an object`);
    const kind = assertText(item.kind ?? item.name, `extension.kinds[${index}].kind`);
    const kindVersion = assertText(item.version, `extension.kinds[${index}].version`);
    const digest = validateDigest(item.digest, `extension.kinds[${index}].digest`);
    return Object.freeze({ kind, version: kindVersion, ...(digest === undefined ? {} : { digest }) });
  });
  const seen = new Set();
  for (const item of normalizedKinds) {
    if (seen.has(item.kind)) fail(`extension declares duplicate kind ${item.kind}`);
    seen.add(item.kind);
  }
  const capabilityBindings = value.capabilityBindings === undefined ? undefined : value.capabilityBindings;
  if (capabilityBindings !== undefined && (capabilityBindings === null || typeof capabilityBindings[Symbol.iterator] !== 'function')) fail('extension.capabilityBindings must be an iterable capability binding list');
  return Object.freeze({ form: dataPackExtensionForm, name, version, ...(value.digest === undefined ? {} : { digest: value.digest }), kinds: Object.freeze(normalizedKinds), ...(capabilityBindings === undefined ? {} : { capabilityBindings: Object.freeze([...capabilityBindings]) }), register: value.register });
}

/** Resolve and validate a consumer extension module. */
export async function loadDataPackExtension(specifier, base = import.meta.url) {
  if (typeof specifier !== 'string' || specifier.trim() === '') fail('extension specifier must be a non-empty string');
  const isWindowsPath = path.win32.isAbsolute(specifier) || /^[A-Za-z]:[\\/]/.test(specifier);
  const isAbsolutePath = isWindowsPath || path.posix.isAbsolute(specifier);
  const isRelativePath = specifier.startsWith('./') || specifier.startsWith('../') || specifier === '.' || specifier === '..';
  const moduleSpecifier = isAbsolutePath
    ? pathToFileURL(specifier).href
    : isRelativePath ? new URL(specifier, base).href : specifier;
  const module = await import(moduleSpecifier);
  return validateDataPackExtension(module.dataPackExtension ?? module.default ?? module);
}

/** Register all consumer-owned kinds through the public registry boundary. */
export async function registerDataPackExtension(registry, extension) {
  if (!isRecord(registry) || typeof registry.register !== 'function') fail('registry must provide register(kind, codec, contract)');
  const checked = validateDataPackExtension(extension);
  if (typeof registry.registerExtension === 'function') {
    await registry.registerExtension(checked);
    return checked;
  }
  await checked.register(registry);
  return checked;
}
