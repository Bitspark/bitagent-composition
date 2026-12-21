/** Return a named fact from a logical or materialized pack. */
export function getFact(pack, name) {
  if (pack === null || typeof pack !== 'object' || typeof name !== 'string') return undefined;
  return pack.facts?.find(([factName]) => factName === name)?.[1];
}

/** Return a named string fact, rejecting missing or non-string values. */
export function requireStringFact(pack, name) {
  const value = getFact(pack, name);
  if (typeof value !== 'string') throw new TypeError(`Fact ${name} must be a string on ${pack?.kind ?? 'unknown pack'}`);
  return value;
}
