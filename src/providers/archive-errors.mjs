export class BundleOperationError extends Error {
  constructor(code, message, details = undefined, options = undefined) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'BundleOperationError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, details = undefined) => {
  const cause = details !== null && typeof details === 'object' ? details.cause : undefined;
  throw new BundleOperationError(code, message, details, cause === undefined ? undefined : { cause });
};
