export * from './types.js';
export * from './errors.js';
export * from './scope.js';
export * from './codec.js';
export * from './registry.js';
export * from './capabilities.js';

export type DataPackPhase = 'logical' | 'materialized';
export type DataPackNodePath = readonly (string | number)[];
export type DataPackNodeMetadata = import('./codec.js').NodeMetadata;
