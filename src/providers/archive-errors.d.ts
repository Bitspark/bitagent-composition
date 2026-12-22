export class BundleOperationError extends Error { code: string; details?: Record<string, unknown>; cause?: unknown }
export function fail(code: string, message: string, details?: Record<string, unknown>): never;
