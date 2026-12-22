import type { DataPackContract } from '../data/pack/model.js';
import type { DataPackCodec } from '../spi/codec.js';
import type { RepositoryReader } from '../providers/repository/reader.js';

export function createRepositoryReaderCodec(options?: { readonly capability?: import('../spi/scope.js').Capability<RepositoryReader> }): DataPackCodec;
export function repositoryReaderContract(kind?: string): DataPackContract;
