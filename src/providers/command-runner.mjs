import { spawn } from 'node:child_process';

const DEFAULT_OUTPUT_LIMIT = 32 * 1024 * 1024;
const DEFAULT_FORCE_KILL_DELAY = 250;

export class CommandRunnerError extends Error {
  constructor(code, message, details = undefined, options = undefined) {
    super(message, options);
    this.name = 'CommandRunnerError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const fail = (code, message, details = undefined, options = undefined) => {
  throw new CommandRunnerError(code, message, details, options);
};

function integerLimit(value, name) {
  if (value === undefined) return DEFAULT_OUTPUT_LIMIT;
  if (!Number.isSafeInteger(value) || value < 0) fail('command_options_invalid', `${name} must be a non-negative safe integer`);
  return value;
}

function validateCommand(command) {
  if (!Array.isArray(command) || command.length === 0 || typeof command[0] !== 'string' || command[0].length === 0 || command.some((part) => typeof part !== 'string')) {
    fail('command_invalid', 'command must be a non-empty array whose executable is a non-empty string');
  }
  return Object.freeze([...command]);
}

function terminateProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null || child.killed) return;
  if (process.platform !== 'win32' && typeof child.pid === 'number') {
    try { process.kill(-child.pid, 'SIGTERM'); return; } catch { /* fall through to the child handle */ }
  }
  try { child.kill('SIGTERM'); } catch { /* the process may have exited concurrently */ }
}

function forceTerminateProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform !== 'win32' && typeof child.pid === 'number') {
    try { process.kill(-child.pid, 'SIGKILL'); return; } catch { /* fall through to the child handle */ }
  }
  try { child.kill('SIGKILL'); } catch { /* the process may have exited concurrently */ }
}

function appendBounded(state, chunk, limit, stream) {
  const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  const remaining = limit - state[stream].length;
  if (remaining > 0) state[stream] = Buffer.concat([state[stream], bytes.subarray(0, remaining)]);
  if (bytes.length > remaining) state.outputLimit = `${stream} exceeded ${limit} bytes`;
}

/**
 * Run a command without blocking the event loop.
 *
 * The returned result distinguishes normal failure, cancellation, timeout,
 * output limits, spawn failure, and signal termination. Non-zero exit codes do
 * not reject the promise because they are part of command evidence. Invalid
 * options reject synchronously with CommandRunnerError. Spawn failures are
 * returned as `spawn_failed` evidence for the caller to classify.
 */
export function runCommand(commandValue, options = {}) {
  const command = validateCommand(commandValue);
  if (options === null || typeof options !== 'object' || Array.isArray(options)) fail('command_options_invalid', 'command options must be an object');
  const cwd = options.cwd;
  if (cwd !== undefined && (typeof cwd !== 'string' || cwd.length === 0)) fail('command_options_invalid', 'cwd must be a non-empty string');
  const timeoutMs = options.timeoutMs;
  if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0)) fail('command_options_invalid', 'timeoutMs must be a non-negative safe integer');
  const maxStdoutBytes = integerLimit(options.maxStdoutBytes, 'maxStdoutBytes');
  const maxStderrBytes = integerLimit(options.maxStderrBytes, 'maxStderrBytes');
  const forceKillDelayMs = options.forceKillDelayMs ?? DEFAULT_FORCE_KILL_DELAY;
  if (!Number.isSafeInteger(forceKillDelayMs) || forceKillDelayMs < 0) fail('command_options_invalid', 'forceKillDelayMs must be a non-negative safe integer');
  const signal = options.signal;
  if (signal !== undefined && (typeof signal !== 'object' || typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function')) fail('command_options_invalid', 'signal must be an AbortSignal');
  if (options.env !== undefined && (options.env === null || typeof options.env !== 'object' || Array.isArray(options.env) || Object.entries(options.env).some(([name, value]) => typeof name !== 'string' || (value !== undefined && typeof value !== 'string')))) fail('command_options_invalid', 'env must map strings to strings or undefined');
  const env = options.env === undefined ? process.env : { ...process.env, ...options.env };
  const startedAt = Date.now();
  const file = command[0];
  const args = command.slice(1);
  const detached = options.detached ?? process.platform !== 'win32';
  const windowsHide = options.windowsHide ?? true;
  if (typeof detached !== 'boolean' || typeof windowsHide !== 'boolean') fail('command_options_invalid', 'detached and windowsHide must be booleans');

  if (signal?.aborted) {
    return Promise.resolve({
      command,
      status: 'cancelled',
      exitCode: null,
      signal: null,
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
      durationMs: Date.now() - startedAt,
      errorCode: 'ABORT_ERR',
      errorMessage: 'command was cancelled before it started',
    });
  }

  return new Promise((resolve) => {
    const state = { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), outputLimit: undefined, reason: undefined, forceTimer: undefined, settled: false };
    let child;
    let timeout;
    let spawnError;
    const abort = () => {
      if (state.settled) return;
      state.reason = 'cancelled';
      terminateProcess(child);
      state.forceTimer = setTimeout(() => forceTerminateProcess(child), forceKillDelayMs);
    };
    const timeoutHandler = () => {
      if (state.settled) return;
      state.reason = 'timed_out';
      terminateProcess(child);
      state.forceTimer = setTimeout(() => forceTerminateProcess(child), forceKillDelayMs);
    };
    const cleanupListeners = () => {
      if (timeout !== undefined) clearTimeout(timeout);
      if (state.forceTimer !== undefined) clearTimeout(state.forceTimer);
      signal?.removeEventListener('abort', abort);
    };
    const finish = (code, childSignal) => {
      if (state.settled) return;
      state.settled = true;
      cleanupListeners();
      const durationMs = Date.now() - startedAt;
      let status;
      if (spawnError) status = 'spawn_failed';
      else if (state.reason === 'cancelled') status = 'cancelled';
      else if (state.reason === 'timed_out') status = 'timed_out';
      else if (state.reason === 'output_limit') status = 'output_limit';
      else if (childSignal) status = 'signaled';
      else status = code === 0 ? 'passed' : 'failed';
      resolve({
        command,
        status,
        // A platform may report a synthetic close code after a spawn error.
        // It is not an exit status from a started command and must not be
        // exposed as one.
        exitCode: spawnError ? null : (typeof code === 'number' ? code : null),
        signal: childSignal ?? null,
        stdout: state.stdout,
        stderr: state.stderr,
        durationMs,
        ...(state.outputLimit ? { errorCode: 'OUTPUT_LIMIT', errorMessage: state.outputLimit } : {}),
        ...(spawnError ? { errorCode: spawnError.code ?? 'SPAWN_FAILED', errorMessage: spawnError.message } : {}),
      });
    };
    try {
      child = spawn(file, args, { cwd, env, shell: false, windowsHide, detached, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      spawnError = error;
      finish(null, null);
      return;
    }
    signal?.addEventListener('abort', abort, { once: true });
    // The signal may have aborted between the preflight check and listener
    // registration. Re-check after attaching so that a child cannot outlive
    // a caller cancellation that won the race with spawn().
    if (signal?.aborted) abort();
    if (timeoutMs !== undefined && timeoutMs > 0) timeout = setTimeout(timeoutHandler, timeoutMs);
    else if (timeoutMs === 0) timeoutHandler();
    child.stdout?.on('data', (chunk) => {
      if (state.settled) return;
      appendBounded(state, chunk, maxStdoutBytes, 'stdout');
      if (state.outputLimit && !state.reason) {
        state.reason = 'output_limit';
        terminateProcess(child);
        state.forceTimer = setTimeout(() => forceTerminateProcess(child), forceKillDelayMs);
      }
    });
    child.stderr?.on('data', (chunk) => {
      if (state.settled) return;
      appendBounded(state, chunk, maxStderrBytes, 'stderr');
      if (state.outputLimit && !state.reason) {
        state.reason = 'output_limit';
        terminateProcess(child);
        state.forceTimer = setTimeout(() => forceTerminateProcess(child), forceKillDelayMs);
      }
    });
    child.once('error', (error) => { spawnError = error; });
    child.once('close', (code, childSignal) => finish(code, childSignal));
  });
}

