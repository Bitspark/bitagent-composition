/**
 * Provider-neutral capability boundary for repository composition.
 *
 * The generic registry supplies an operation-scoped provider object. This
 * module only defines the repository provider's required capability names and
 * validates an implementation. It performs no Git, process, archive, or
 * filesystem operation itself.
 */

const required = Object.freeze({
  git: Object.freeze(['worktreeRoot', 'head', 'trackedFiles', 'hasDirtyWorktree']),
  workspaces: Object.freeze(['create']),
  commands: Object.freeze(['run']),
  archives: Object.freeze(['write', 'read', 'verify']),
  artifacts: Object.freeze(['put', 'resolve']),
});

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Names and required methods of the repository provider capability groups. */
export const repositoryCapabilityRequirements = required;

/** Validate a consumer-supplied repository capability binding. */
export function validateRepositoryCapabilities(services) {
  if (!isRecord(services)) throw new TypeError('repository capabilities must be an object');
  for (const [name, methods] of Object.entries(required)) {
    const service = services[name];
    if (!isRecord(service)) throw new TypeError(`repository capability ${name} is required`);
    for (const method of methods) {
      if (typeof service[method] !== 'function') throw new TypeError(`repository capability ${name}.${method} is required`);
    }
  }
  return services;
}
