import type { DataPackRegistry } from '../spi/registry.js';
import type { RegisteredDataPackRegistry } from '../v2/registry.js';

export interface DataPackExtensionKind {
  readonly kind: string;
  readonly version: string;
  readonly digest?: string;
}

export interface DataPackExtension {
  readonly form: 'bitspark.composition.extension/2';
  readonly name: string;
  readonly version: string;
  readonly digest?: string;
  readonly kinds?: readonly DataPackExtensionKind[];
  readonly register: (registry: DataPackRegistry) => void | Promise<void>;
}

export declare const dataPackExtensionForm: DataPackExtension['form'];
export declare function validateDataPackExtension(value: unknown): DataPackExtension;
export declare function loadDataPackExtension(specifier: string, base?: string | URL): Promise<DataPackExtension>;
export declare function registerDataPackExtension(registry: DataPackRegistry | RegisteredDataPackRegistry, extension: unknown): Promise<DataPackExtension>;
