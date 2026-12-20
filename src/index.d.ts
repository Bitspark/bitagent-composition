export const LOCK_SCHEMA: 'bitagent-composition/lock';
export const RESULT_SCHEMA: 'bitagent-composition/result';
export const SCHEMA_VERSION: 1;
export const OUTCOMES: readonly ['passed', 'failed', 'not-run', 'broken'];
export const EVIDENCE_CLASSES: readonly ['contract', 'implementation', 'performance', 'comparison', 'verification'];

export interface Pick { repository: string; commit: string; version?: string; artifact?: string; [key: string]: unknown }
export interface CompositionLock { schema: 'bitagent-composition/lock'; version: 1; product: string; picks: Record<string, Pick>; inputs?: Record<string, unknown>; metadata?: Record<string, unknown>; digest?: string }
export type Outcome = 'passed' | 'failed' | 'not-run' | 'broken';
export type EvidenceClass = 'contract' | 'implementation' | 'performance' | 'comparison' | 'verification';
export interface CompositionResult { schema: 'bitagent-composition/result'; version: 1; lockDigest: string; case: string; variant?: string; outcome: Outcome; evidence: EvidenceClass; details?: Record<string, unknown>; measured?: Record<string, number> }
export interface Verification { ok: boolean; errors: string[]; results: CompositionResult[]; lockDigest?: string }
export function canonicalJson(value: unknown): string;
export function validatePick(value: unknown, name?: string): Pick;
export function validateLock(value: unknown): CompositionLock;
export function createLock(input: { product: string; picks: Record<string, Pick>; inputs?: Record<string, unknown>; metadata?: Record<string, unknown> }): CompositionLock;
export function lockDigest(lock: CompositionLock): string;
export function withLockDigest(lock: CompositionLock): CompositionLock & { digest: string };
export function resultKey(result: CompositionResult): string;
export function validateResult(value: unknown): CompositionResult;
export function createResult(input: { lockDigest: string; case: string; variant?: string; outcome: Outcome; evidence: EvidenceClass; details?: Record<string, unknown>; measured?: Record<string, number> }): CompositionResult;
export function verifyResults(lock: CompositionLock, results: unknown, options?: { expectedCases?: Array<string | { case: string; variant?: string }> }): Verification;
export function parseJson(text: string, name?: string): unknown;
import type { RuntimeInput, RuntimeInstance, RuntimeProvider } from '@bitspark/bitagent-provider-runtime';

export function runWithProvider<TInstance extends RuntimeInstance, TResult>(provider: RuntimeProvider<TInstance>, input: RuntimeInput, use: (instance: TInstance) => Promise<TResult> | TResult): Promise<TResult>;
