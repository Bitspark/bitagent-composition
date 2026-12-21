export type CommandStatus = 'passed' | 'failed' | 'spawn_failed' | 'cancelled' | 'timed_out' | 'output_limit' | 'signaled';
export interface CommandRunnerOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly maxStdoutBytes?: number;
  readonly maxStderrBytes?: number;
  readonly forceKillDelayMs?: number;
  readonly detached?: boolean;
  readonly windowsHide?: boolean;
}
export interface CommandResult {
  readonly command: readonly string[];
  readonly status: CommandStatus;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: Uint8Array;
  readonly stderr: Uint8Array;
  readonly durationMs: number;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}
export class CommandRunnerError extends Error {
  readonly code: string;
  readonly details?: unknown;
}
export function runCommand(command: readonly string[], options?: CommandRunnerOptions): Promise<CommandResult>;

