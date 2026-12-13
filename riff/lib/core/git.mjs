import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fail, run } from './cli.mjs';

export function gitRoot(candidate = process.cwd()) {
  try {
    return path.resolve(run('git', ['rev-parse', '--show-toplevel'], { cwd: candidate }));
  } catch {
    fail(`not inside a Git repository: ${candidate}`);
  }
}

export function localGitConfig(root, key) {
  try { return run('git', ['config', '--local', '--get', key], { cwd: root }) || null; } catch { return null; }
}

// The main checkout of a linked worktree, or null when `root` is the main checkout itself.
export function mainCheckoutOf(root) {
  const git = (flag) => realpathSync(run('git', ['rev-parse', '--path-format=absolute', flag], { cwd: root }));
  const common = git('--git-common-dir');
  return git('--git-dir') === common ? null : path.dirname(common);
}

// The existing linked worktrees of root's repository, root itself excluded.
export function otherWorktrees(root) {
  const self = realpathSync(root);
  return run('git', ['worktree', 'list', '--porcelain'], { cwd: root }).split('\n')
    .filter((line) => line.startsWith('worktree ')).map((line) => line.slice('worktree '.length))
    .filter((worktree) => existsSync(worktree) && realpathSync(worktree) !== self);
}

export function candidateTree(root) {
  try { return run('git', ['write-tree'], { cwd: root }); }
  catch { throw new Error('stage the complete candidate before recording validation or review'); }
}

export function baseline(root) {
  try { return run('git', ['rev-parse', 'HEAD'], { cwd: root }); }
  catch { return run('git', ['hash-object', '-w', '-t', 'tree', '--stdin'], { cwd: root, input: '', stdio: ['pipe', 'pipe', 'pipe'] }); }
}

export function gitCommonDir(directory) {
  return realpathSync(run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: directory }));
}

// Untracked files Git doesn't ignore, as `git status` counts them. `riff finish --check` refuses while any is there,
// and the pilot reads the same list before it proposes the final report.
export function untrackedFiles(root) {
  return run('git', ['ls-files', '-z', '--others', '--exclude-standard'], { cwd: root }).split('\0').filter(Boolean);
}
