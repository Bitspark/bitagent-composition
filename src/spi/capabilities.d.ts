import type { Capability } from './scope.js';

/** Example service shape. Providers may define any capability type. */
export interface DigestService {
  sha256(value: string): string;
}

export type DataPackCapability<T = unknown> = Capability<T>;
