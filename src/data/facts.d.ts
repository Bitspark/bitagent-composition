import type { LogicalPack, MaterializedPack, BundleJsonValue } from './model.js';

export function getFact(pack: LogicalPack | MaterializedPack, name: string): BundleJsonValue | undefined;
export function requireStringFact(pack: LogicalPack | MaterializedPack, name: string): string;
