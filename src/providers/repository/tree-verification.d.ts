import type { BundleManifest } from '../../data/composition/model.js';

export interface TreeDifference {
  readonly kind: 'missing' | 'additional' | 'size' | 'digest' | 'type' | 'target' | 'executable';
  readonly path: string;
  readonly expected?: unknown;
  readonly actual?: unknown;
}

export interface TreeVerificationResult {
  readonly ok: true;
  readonly manifest: BundleManifest;
  readonly manifestPath: string;
  readonly root: string;
  readonly rootDirectory: string;
  readonly files: number;
}

export function verifyMaterializedTree(input: { treePath: string }): TreeVerificationResult;
