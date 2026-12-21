/**
 * An offline repository snapshot materializer.
 *
 * The repository identity is declared as facts and the already-materialized
 * snapshot is supplied through the `tree` slot.  Checkout, network access and
 * any authority that establishes that the bytes match the commit remain
 * caller-owned.  This keeps the materializer deterministic and gives it no
 * host filesystem access outside its scoped output context.
 */

export const repositoryBundleKind = 'bitspark.repository/1';

function factValue(facts, name) {
  return facts.find((fact) => fact[0] === name)?.[1];
}

function requiredText(facts, name) {
  const value = factValue(facts, name);
  if (typeof value !== 'string' || value.length === 0) throw new Error(`repository bundle requires a non-empty ${name} fact`);
  return value;
}

/**
 * Composes a repository identity around an offline tree slot.
 *
 * Required facts are `repository` and a lower-case 40-character `commit`.
 * The declaration must contain exactly one slot named `tree`, which is copied
 * into the result root.  The returned facts preserve the declaration facts.
 */
export const repositoryComposer = Object.freeze({
  async compose(pack, context) {
    const facts = pack?.facts;
    const slots = pack?.slots;
    const repository = requiredText(facts, 'repository');
    const commit = requiredText(facts, 'commit');
    if (!/^[0-9a-f]{40}$/u.test(commit)) throw new Error('repository bundle commit must be a lower-case full Git SHA-1');
    if (slots === null || typeof slots !== 'object' || Array.isArray(slots)) throw new Error('repository bundle slots must be an object');
    const slotNames = Object.keys(slots);
    if (slotNames.length !== 1 || slotNames[0] !== 'tree' || !Array.isArray(slots.tree) || slots.tree.length !== 1) {
      throw new Error('repository bundle requires exactly one materialized tree slot');
    }
    const output = typeof context?.context === 'function' ? context.context() : undefined;
    if (!output || typeof output.copy !== 'function') throw new Error('repository bundle requires a scoped output context');
    await output.copy(slots.tree[0]);
    return { kind: pack.kind, facts: [['commit', commit], ['repository', repository]], slots };
  },
  async decompose(pack) {
    return { kind: pack.kind, facts: pack.facts, slots: pack.slots };
  },
});

/** Register the offline repository kind on a caller-owned registry. */
export function registerRepositoryComposer(registry) {
  registry.register(repositoryBundleKind, repositoryComposer);
  return registry;
}

