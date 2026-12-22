import { execFileSync, spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';

/** Create the low-level Git reader used by repository composition. */
export function createGitReader({ fail, maxBuffer, blobMaxBuffer, commitPattern }) {
  if (typeof fail !== 'function') throw new TypeError('createGitReader requires fail');
  const commandLimit = maxBuffer ?? 256 * 1024 * 1024;
  const blobLimit = blobMaxBuffer ?? commandLimit;
  const commit = commitPattern ?? /^[0-9a-f]{40}$/;
  function git(root, args, encoding = 'utf8') {
    try {
      return execFileSync('git', ['-C', root, ...args], { encoding, maxBuffer: commandLimit, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      const message = error?.stderr?.toString?.().trim() || error?.message || String(error);
      fail('source_invalid', message, { cause: error });
    }
  }
  function canonicalFolder(root) {
    try { return realpathSync.native(path.resolve(root)); }
    catch { return path.resolve(root); }
  }
  function gitWorktreeRoot(root) {
    const supplied = canonicalFolder(root);
    const top = canonicalFolder(git(root, ['rev-parse', '--show-toplevel']).trim());
    if (top !== supplied) fail('source_invalid', `source root is not its own Git worktree root: ${root}`);
    return top;
  }
  function gitHead(root) {
    gitWorktreeRoot(root);
    const head = git(root, ['rev-parse', 'HEAD']).trim();
    if (!commit.test(head)) fail('source_invalid', `source at ${root} has no full commit`);
    return head;
  }
  function gitBlob(root, relative) {
    try {
      const result = spawnSync('git', ['-C', root, 'cat-file', 'blob', `HEAD:${relative}`], { encoding: 'buffer', maxBuffer: blobLimit, stdio: ['ignore', 'pipe', 'pipe'] });
      if (result.error || result.status !== 0) throw result.error ?? new Error(result.stderr?.toString?.().trim() || `git exited with status ${result.status}`);
      return result.stdout;
    } catch (error) {
      const message = error?.stderr?.toString?.().trim() || error?.message || String(error);
      fail('source_invalid', `cannot read tracked file ${relative}: ${message}`, { cause: error });
    }
  }
  return Object.freeze({ git, canonicalFolder, gitWorktreeRoot, gitHead, gitBlob });
}