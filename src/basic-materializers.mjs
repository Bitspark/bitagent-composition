import { createHash } from 'node:crypto';

export const FILE_BUNDLE_KIND = 'bitspark.bundle.file/1';
export const DIRECTORY_BUNDLE_KIND = 'bitspark.bundle.directory/1';

function factMap(facts) {
  if (!Array.isArray(facts)) throw new TypeError('bundle facts must be an array');
  return new Map(facts.map((fact) => [fact[0], fact[1]]));
}

function requiredFact(facts, name) {
  const values = factMap(facts);
  if (!values.has(name)) throw new TypeError(`${name} fact is required`);
  return values.get(name);
}

function optionalFact(facts, name, fallback) {
  const values = factMap(facts);
  return values.has(name) ? values.get(name) : fallback;
}

function outputContext(context) {
  if (context === null || typeof context !== 'object' || typeof context.context !== 'function') {
    throw new TypeError('bundle materializer requires a scoped output context');
  }
  const output = context.context();
  if (output === null || typeof output !== 'object') throw new TypeError('bundle materializer requires a scoped output context');
  return output;
}

function slotChildren(slots, name) {
  if (slots === null || typeof slots !== 'object' || Array.isArray(slots)) throw new TypeError('bundle slots must be an object');
  const value = slots[name];
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new TypeError(`bundle slot ${name} must be an array`);
  return value;
}

function assertNoSlots(slots) {
  if (slots === null || typeof slots !== 'object' || Array.isArray(slots)) throw new TypeError('bundle slots must be an object');
  if (Object.keys(slots).length !== 0) throw new TypeError('file bundles do not accept slots');
}

function base64Bytes(value) {
  if (typeof value !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new TypeError('base64 content must use canonical base64 text');
  }
  return Buffer.from(value, 'base64');
}

function digest(bytes) {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

/**
 * Composes one file from declarative facts.
 *
 * Required facts are `path` and `content`. `encoding` may be `utf8` or
 * `base64`, and `executable` may request executable output bits.
 */
export const fileBundleComposer = Object.freeze({
  async compose(pack, context) {
    const facts = pack?.facts;
    const slots = pack?.slots;
    assertNoSlots(slots);
    const output = outputContext(context);
    const relativePath = requiredFact(facts, 'path');
    const content = requiredFact(facts, 'content');
    if (typeof relativePath !== 'string' || relativePath.length === 0) throw new TypeError('file path fact must be a non-empty string');
    if (typeof content !== 'string') throw new TypeError('file content fact must be a string');
    const encoding = optionalFact(facts, 'encoding', 'utf8');
    if (encoding !== 'utf8' && encoding !== 'base64') throw new TypeError('file encoding fact must be utf8 or base64');
    const executable = optionalFact(facts, 'executable', false);
    if (typeof executable !== 'boolean') throw new TypeError('file executable fact must be boolean');
    const bytes = encoding === 'base64' ? base64Bytes(content) : Buffer.from(content, 'utf8');
    await output.writeFile(relativePath, bytes);
    if (executable) await output.setExecutable(relativePath, true);
    return {
      kind: pack.kind,
      facts: [
        ['path', relativePath],
        ['size', bytes.length],
        ['sha256', digest(bytes)],
        ['executable', executable],
      ],
      slots: {},
    };
  },
  async decompose(pack, context) {
    const input = typeof context?.context === 'function' ? context.context() : undefined;
    if (!input || typeof input.readFile !== 'function') throw new TypeError('file bundle decompose requires a scoped input context');
    assertNoSlots(pack?.slots ?? {});
    const relativePath = requiredFact(pack.facts, 'path');
    if (typeof relativePath !== 'string' || relativePath.length === 0) throw new TypeError('file path fact must be a non-empty string');
    const bytes = Buffer.from(await input.readFile(relativePath));
    return {
      kind: pack.kind,
      facts: [['path', relativePath], ['content', bytes.toString('base64')], ['encoding', 'base64']],
      slots: {},
    };
  },
});

/**
 * Composes a directory by composing child bundle roots.
 *
 * Each slot name is a relative destination directory. The special slot name
 * `.` merges a child bundle into the directory root.
 */
export const directoryBundleComposer = Object.freeze({
  async compose(pack, context) {
    const facts = pack?.facts;
    const slots = pack?.slots;
    if (!Array.isArray(facts)) throw new TypeError('bundle facts must be an array');
    const output = outputContext(context);
    if (slots === null || typeof slots !== 'object' || Array.isArray(slots)) throw new TypeError('bundle slots must be an object');
    const entries = Object.keys(slots).sort();
    for (const entry of entries) {
      const children = slotChildren(slots, entry);
      for (const child of children) await output.copy(child, entry);
    }
    return { kind: pack.kind, facts: [['entries', entries]], slots };
  },
  async decompose(pack) {
    return { kind: pack.kind, facts: pack.facts, slots: pack.slots };
  },
});

/** Registers the built-in declarative file and directory kinds. */
export function registerBasicComposers(registry) {
  if (registry === null || typeof registry !== 'object' || typeof registry.register !== 'function') throw new TypeError('registry must provide register(kind, implementation)');
  registry.register(FILE_BUNDLE_KIND, fileBundleComposer);
  registry.register(DIRECTORY_BUNDLE_KIND, directoryBundleComposer);
  return registry;
}
