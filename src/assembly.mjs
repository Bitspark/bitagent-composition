import { canonicalJson } from './phase1.mjs';

/**
 * The generic assembly kind copies each resolved child slot into a named
 * directory and writes a deterministic manifest describing those slots.
 * It deliberately has no knowledge of Git, package managers, or a network.
 */
export const bundleAssemblyKind = 'bitspark.bundle-assembly/1';
export const bundleAssemblyManifestForm = 'bitspark.bundle-assembly-manifest/v1';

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
 * Materializer for `bitspark.bundle-assembly/1`.
 *
 * Facts understood by this implementation are `manifestPath` (the relative
 * manifest filename, default `bundle-manifest.json`) and `includeFacts`
 * (whether each child result's facts are included, default true). Every other
 * fact remains domain metadata and is returned unchanged.
 */
export const bundleAssemblyMaterializer = Object.freeze({
  async materialize(facts, slots, context) {
    const output = context?.output;
    if (!output || typeof output.copy !== 'function' || typeof output.writeFile !== 'function') throw new TypeError('bundle assembly requires a BundleContext output');
    const target = manifestPath(factValue(facts, 'manifestPath', 'bundle-manifest.json'));
    const includeFacts = factValue(facts, 'includeFacts', true);
    if (typeof includeFacts !== 'boolean') throw new TypeError('includeFacts must be boolean');
    const manifestSlots = {};
    for (const [name, bundle] of Object.entries(slots)) {
      await output.copy(bundle, name);
      const entry = { path: name };
      if (includeFacts) entry.facts = bundle.facts;
      manifestSlots[name] = entry;
    }
    const manifest = { form: bundleAssemblyManifestForm, slots: manifestSlots };
    await output.writeFile(target, Buffer.from(`${canonicalJson(manifest)}\n`, 'utf8'));
    return { facts };
  },
});

/** Register the agnostic assembly kind on a caller-owned registry. */
export function registerBundleAssembly(registry) {
  if (!registry || typeof registry.register !== 'function') throw new TypeError('registry must provide register(kind, materializer)');
  registry.register(bundleAssemblyKind, bundleAssemblyMaterializer);
  return registry;
}
