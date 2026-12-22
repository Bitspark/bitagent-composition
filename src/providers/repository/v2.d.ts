import type { DataPackRegistryOptions } from '../../spi/registry.js';
import type { BundleKindRegistrationV2, RegisteredDataPackRegistry } from '../../v2/registry.js';
export interface RepositoryV2Provider { compose(input: unknown): unknown; decompose(input: unknown): unknown }
export function createRepositoryRegistryV2(options: { provider: RepositoryV2Provider; implementationDigest: string; options?: DataPackRegistryOptions }): RegisteredDataPackRegistry;
export const repositoryV2Kinds: readonly string[];
export const repositoryV2Registration: BundleKindRegistrationV2;
export interface ShippedRepositoryProviderOptions { readonly request: object; readonly sources: object; readonly outDirectory?: string; readonly compose?: (input: unknown) => unknown | Promise<unknown>; readonly verify?: (input: unknown) => unknown | Promise<unknown>; readonly into?: string }
export function createShippedRepositoryProvider(options: ShippedRepositoryProviderOptions): RepositoryV2Provider;
