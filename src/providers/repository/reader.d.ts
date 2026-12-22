import type { BundleFact, DataPackMaterialization, SlotMap } from '../../data/pack/model.js';
import type { Capability } from '../../spi/scope.js';

export const repositoryReaderKind: 'bitspark.repository.reader/2';
export interface RepositoryReadRequest {
  readonly repository: string;
  readonly commit: string;
  readonly subdirectory?: string;
  readonly signal: AbortSignal;
}
export interface RepositoryReadOutput {
  readonly facts: readonly BundleFact[];
  readonly slots: SlotMap<DataPackMaterialization>;
}
export interface RepositoryReader {
  read(request: RepositoryReadRequest): RepositoryReadOutput | PromiseLike<RepositoryReadOutput>;
}
export const repositoryReaderCapability: Capability<RepositoryReader>;
export function validateRepositoryReader(value: unknown): RepositoryReader;
export function repositoryReadRequest(facts: readonly BundleFact[], signal: AbortSignal): RepositoryReadRequest;
