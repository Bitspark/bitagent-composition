import type { DataPackDeclaration, DataPackMaterialization, BundleJsonValue } from './model.js';

export function getFact(pack: DataPackDeclaration | DataPackMaterialization, name: string): BundleJsonValue | undefined;
export function requireStringFact(pack: DataPackDeclaration | DataPackMaterialization, name: string): string;
