import { canonicalJson } from '../data/model.mjs';
import { BundleInputError, createBundleInput } from '../providers/bundle-input.mjs';

/**
 * The generic assembly kind copies each resolved child slot into a named
 * directory and writes a deterministic manifest describing those slots.
 * It deliberately has no knowledge of Git, package managers, or a network.
 */
export const bundleAssemblyKind = 'bitspark.bundle-assembly/1';
export const bundleAssemblyManifestForm = 'bitspark.bundle-assembly-manifest/v2';

function factValue(facts, name, fallback) {
  const fact = facts.find((item) => item[0] === name);
  return fact === undefined ? fallback : fact[1];
}

function manifestPath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0') || value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:[\\/]/u.test(value)) {
    throw new TypeError('manifestPath must be a relative file path');
  }
  const normalized = value.replaceAll('\\', '/');
  const parts = normalized.split('/');
  if (parts.some((part) => part.length === 0 || part === '.' || part === '..')) throw new TypeError('manifestPath must not contain empty or dot path segments');
  return normalized;
}

/**
 * Composer for `bitspark.bundle-assembly/1`.
 *
 * Facts understood by this implementation are `manifestPath` (the relative
 * manifest filename, default `bundle-manifest.json`) and `includeFacts`
 * (whether each child result's facts are included, default true). Every other
 * fact remains domain metadata and is returned unchanged.
 */
export const bundleAssemblyComposer = Object.freeze({
  async compose(pack, context) {
    const facts = pack?.facts;
    const slots = pack?.slots;
    const output = typeof context?.context === 'function' ? context.context() : undefined;
    if (!output || typeof output.copy !== 'function' || typeof output.writeFile !== 'function') throw new TypeError('bundle assembly requires a BundleContext output');
    const target = manifestPath(factValue(facts, 'manifestPath', 'bundle-manifest.json'));
    const includeFacts = factValue(facts, 'includeFacts', true);
    if (typeof includeFacts !== 'boolean') throw new TypeError('includeFacts must be boolean');
    if (slots === null || typeof slots !== 'object' || Array.isArray(slots)) throw new TypeError('bundle slots must be an object');
    const manifestSlots = {};
    for (const name of Object.keys(slots).sort()) {
      const entries = [];
      for (const bundle of slotChildren(slots, name)) {
        await output.copy(bundle, name);
        const entry = { path: name };
        if (includeFacts) entry.facts = bundle.facts;
        entries.push(entry);
      }
      manifestSlots[name] = entries;
    }
    const manifest = { form: bundleAssemblyManifestForm, slots: manifestSlots };
    await output.writeFile(target, Buffer.from(`${canonicalJson(manifest)}\n`, 'utf8'));
    return { kind: pack.kind, facts, slots };
  },
  async decompose(pack, context) {
    const input = typeof context?.context === 'function' ? context.context() : undefined;
    if (!input || typeof input.readFile !== 'function') throw new TypeError('bundle assembly decompose requires a scoped input context');
    await decomposeBundleAssembly(input);
    return { kind: pack.kind, facts: pack.facts, slots: pack.slots };
  },
});

/** Register the agnostic assembly kind on a caller-owned registry. */
export function registerBundleAssembly(registry) {
  if (!registry || typeof registry.register !== 'function') throw new TypeError('registry must provide register(kind, composer)');
  registry.register(bundleAssemblyKind, bundleAssemblyComposer, {
    compose: (scope) => scope.output,
    decompose: (scope) => scope.input,
  });
  return registry;
}

function manifestError(message, details = undefined) {
  throw new BundleInputError('assembly_manifest_invalid', message, details);
}

function record(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) manifestError(`${label} must be an object`);
  return value;
}

function slotChildren(slots, name) {
  if (slots === null || typeof slots !== 'object' || Array.isArray(slots)) throw new TypeError('bundle slots must be an object');
  const value = slots[name];
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new TypeError(`bundle slot ${name} must be an array`);
  return value;
}

/**
 * Decompose a materialized assembly bundle into read-only child inputs.
 *
 * The assembly manifest records child paths and optional materialization facts,
 * so this operation recovers materialized parts. It does not invent child
 * declaration kinds that the assembly never stored.
 */
export async function decomposeBundleAssembly(inputOrBundle) {
  const input = inputOrBundle?.readFile === undefined ? createBundleInput(inputOrBundle?.bundle ?? inputOrBundle) : inputOrBundle;
  if (input === null || typeof input !== 'object' || typeof input.readFile !== 'function' || input.bundle === undefined) {
    manifestError('decomposeBundleAssembly requires a BundleInput');
  }
  let manifest;
  try {
    const target = manifestPath(factValue(input.bundle.facts, 'manifestPath', 'bundle-manifest.json'));
    const bytes = await input.readFile(target);
    manifest = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch (error) {
    if (error instanceof BundleInputError) throw error;
    manifestError(`cannot read assembly manifest: ${error instanceof Error ? error.message : String(error)}`);
  }
  record(manifest, 'assembly manifest');
  if (manifest.form !== bundleAssemblyManifestForm) manifestError(`assembly manifest must be ${bundleAssemblyManifestForm}`);
  const manifestSlots = record(manifest.slots, 'assembly manifest slots');
  const paths = [];
  const slots = {};
  for (const [name, values] of Object.entries(manifestSlots)) {
    if (name.length === 0) manifestError('assembly slot names must be non-empty');
    if (!Array.isArray(values)) manifestError(`assembly manifest slot ${name} must be an array`);
    const children = [];
    for (const value of values) {
      const entry = record(value, `assembly manifest slot ${name}`);
      const keys = Object.keys(entry);
      if (!keys.every((key) => key === 'path' || key === 'facts')) manifestError(`assembly manifest slot ${name} contains an unknown field`);
      if (typeof entry.path !== 'string' || entry.path.length === 0) manifestError(`assembly manifest slot ${name} must declare a path`);
      if (entry.path === '.') manifestError(`assembly manifest slot ${name} may not point at the bundle root`);
      const facts = entry.facts === undefined ? [] : entry.facts;
      children.push(input.child(entry.path, facts));
      paths.push([name, entry.path]);
    }
    slots[name] = children;
  }
  for (const [, left] of paths) for (const [, right] of paths) {
    if (left !== right && (left.startsWith(`${right}/`) || right.startsWith(`${left}/`))) manifestError('assembly manifest slots overlap');
  }
  return Object.freeze({
    facts: input.bundle.facts,
    slots: Object.freeze(slots),
    manifest,
  });
}
