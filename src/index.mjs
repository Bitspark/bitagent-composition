export * from './phase1.mjs';

/** Runs one provider instance while guaranteeing its close hook is awaited. */
export async function runWithProvider(provider, input, use) {
  if (typeof provider !== 'function') throw new TypeError('provider must be a function');
  if (typeof use !== 'function') throw new TypeError('use must be a function');
  const instance = await provider(input);
  if (instance === null || typeof instance !== 'object' || typeof instance.close !== 'function') throw new TypeError('provider returned no runtime instance with close()');
  try { return await use(instance); } finally { await instance.close(); }
}
