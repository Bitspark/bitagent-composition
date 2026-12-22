export class CompositionValidationError extends TypeError {
  constructor(code, message, path) {
    super(path ? `${path}: ${message}` : message);
    this.name = 'CompositionValidationError';
    this.code = code;
    if (path) this.path = path;
  }
}

export const fail = (code, message, path) => { throw new CompositionValidationError(code, message, path); };
export const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);