import assert from 'node:assert/strict';
import { test } from 'node:test';
import process from 'node:process';
import { runCommand, CommandRunnerError } from '../src/providers/command-runner.mjs';

const node = (script) => [process.execPath, '-e', script];

test('async command runner captures successful output and arguments', async () => {
  const result = await runCommand(node('process.stdout.write(process.env.RUNNER_TEST_VALUE)'), { env: { RUNNER_TEST_VALUE: 'captured' } });
  assert.equal(result.status, 'passed');
  assert.equal(result.exitCode, 0);
  assert.equal(Buffer.from(result.stdout).toString(), 'captured');
});

test('async command runner distinguishes nonzero exit', async () => {
  const result = await runCommand(node('process.stderr.write("bad"); process.exit(7)'));
  assert.equal(result.status, 'failed');
  assert.equal(result.exitCode, 7);
  assert.equal(Buffer.from(result.stderr).toString(), 'bad');
});

test('async command runner returns spawn failures as evidence', async () => {
  const result = await runCommand(['__bitspark_missing_command_for_test__']);
  assert.equal(result.status, 'spawn_failed');
  assert.equal(result.exitCode, null);
  assert.equal(result.errorCode, 'ENOENT');
});

test('async command runner reports cancellation before spawning', async () => {
  const controller = new AbortController();
  controller.abort();
  const result = await runCommand(node('process.exit(99)'), { signal: controller.signal });
  assert.equal(result.status, 'cancelled');
  assert.equal(result.exitCode, null);
  assert.equal(result.errorCode, 'ABORT_ERR');
});

test('async command runner cancels a running child and cleans up', async () => {
  const controller = new AbortController();
  const pending = runCommand(node('setTimeout(() => {}, 10000)'), { signal: controller.signal, forceKillDelayMs: 25 });
  setTimeout(() => controller.abort(), 20);
  const result = await pending;
  assert.equal(result.status, 'cancelled');
});

test('async command runner distinguishes timeout', async () => {
  const result = await runCommand(node('setTimeout(() => {}, 10000)'), { timeoutMs: 20, forceKillDelayMs: 25 });
  assert.equal(result.status, 'timed_out');
});

test('async command runner bounds stdout and reports output limit', async () => {
  const result = await runCommand(node('process.stdout.write("x".repeat(1000000))'), { maxStdoutBytes: 128, forceKillDelayMs: 25 });
  assert.equal(result.status, 'output_limit');
  assert.equal(result.stdout.byteLength, 128);
  assert.equal(result.errorCode, 'OUTPUT_LIMIT');
});

test('async command runner rejects malformed command options', async () => {
  assert.throws(() => runCommand([]), (error) => error instanceof CommandRunnerError && error.code === 'command_invalid');
  assert.throws(() => runCommand(node('0'), { maxStdoutBytes: -1 }), (error) => error instanceof CommandRunnerError && error.code === 'command_options_invalid');
});

