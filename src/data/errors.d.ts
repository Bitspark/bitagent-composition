export class CompositionValidationError extends TypeError { code: string; path?: string }
export const isRecord: (value: unknown) => value is Record<string, unknown>;
export const fail: (code: string, message: string, path?: string) => never;