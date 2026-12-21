export interface DataPackErrorDetails {
  readonly operation?: 'compose' | 'decompose';
  readonly path?: readonly (string | number)[];
  readonly kind?: string;
  readonly slot?: string;
  readonly index?: number;
  readonly cause?: unknown;
  readonly [key: string]: unknown;
}

export class DataPackRegistryError extends Error {
  readonly code: string;
  readonly details?: DataPackErrorDetails;
}
export { DataPackRegistryError as DataPackError };
