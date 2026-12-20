export * from './phase1.d.ts';
import type { RuntimeInput, RuntimeInstance, RuntimeProvider } from '@bitspark/bitagent-provider-runtime';
export function runWithProvider<TInstance extends RuntimeInstance, TResult>(provider: RuntimeProvider<TInstance>, input: RuntimeInput, use: (instance: TInstance) => Promise<TResult> | TResult): Promise<TResult>;
