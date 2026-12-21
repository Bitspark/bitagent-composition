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
 * Materializes a repository identity around an offline tree slot.
 *
 * Required facts are `repository` and a lower-case 40-character `commit`.
 * The declaration must contain exactly one slot named `tree`, which is copied
 * into the result root.  The returned facts preserve the declaration facts.
 */
export const repositoryMaterializer = Object.freeze({
  async materialize(facts, slots, context) {
    const repository = requiredText(facts, 'repository');
    const commit = requiredText(facts, 'commit');
    if (!/^[0-9a-f]{40}$/u.test(commit)) throw new Error('repository bundle commit must be a lower-case full Git SHA-1');
    const slotNames = Object.keys(slots);
    if (slotNames.length !== 1 || slotNames[0] !== 'tree' || slots.tree === undefined) {
      throw new Error('repository bundle requires exactly one materialized tree slot');
    }
    if (!context?.output || typeof context.output.copy !== 'function') throw new Error('repository bundle requires a scoped output context');
    await context.output.copy(slots.tree);
    return { facts: [['commit', commit], ['repository', repository]] };
  },
});

/** Register the offline repository kind on a caller-owned registry. */
export function registerRepositoryMaterializer(registry) {
  registry.register(repositoryBundleKind, repositoryMaterializer);
  return registry;
}

