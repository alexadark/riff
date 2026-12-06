import { mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { run } from '../core/cli.mjs';
import { frameworkDirFor, frameworkTarget, pathExists } from '../core/paths.mjs';

// A background review reads its candidate from a snapshot that nothing changes while it runs
// (riff/references/background-reviews.md): a detached Git worktree in the system temporary folder, whose HEAD is the
// checkout's HEAD and whose index and files are the candidate tree, so `git diff --cached` shows what the checkout
// showed. The project's link to RIFF isn't tracked: the snapshot gets its own link to the same RIFF folder. The
// folder is named after the review process, so a snapshot whose process is gone is known as stale.

const PREFIX = 'riff-review-snapshot-';

export const isReviewSnapshot = (worktree) => path.basename(String(worktree)).startsWith(PREFIX);

// Whether the process that made the snapshot still runs; an unreadable name counts as alive, so it stays.
export function snapshotAlive(worktree) {
  const pid = Number(/^(\d+)-/.exec(path.basename(worktree).slice(PREFIX.length))?.[1]);
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}

const git = (cwd, args) => run('git', args, { cwd });

// Removes a snapshot: its folder (the reviewer may have left files there) and its worktree entry.
export function removeSnapshot(root, worktree) {
  try { git(root, ['worktree', 'remove', '--force', worktree]); } catch { /* removed below */ }
  rmSync(worktree, { recursive: true, force: true });
  try { git(root, ['worktree', 'prune']); } catch { /* the entry goes at the next prune */ }
}

// The snapshots of the repository left by a review process that is gone.
function staleSnapshots(root) {
  return git(root, ['worktree', 'list', '--porcelain']).split('\n')
    .filter((line) => line.startsWith('worktree ')).map((line) => line.slice('worktree '.length))
    .filter((worktree) => isReviewSnapshot(worktree) && !snapshotAlive(worktree));
}

// Creates the snapshot of `tree` and returns its folder. Throws when it can't, after removing what it made.
export function createSnapshot(root, tree) {
  try { for (const worktree of staleSnapshots(root)) removeSnapshot(root, worktree); } catch { /* a leftover never blocks a review */ }
  let folder = null;
  try {
    folder = realpathSync(mkdtempSync(path.join(tmpdir(), `${PREFIX}${process.pid}-`)));
    let head = null;
    try { head = git(root, ['rev-parse', '--verify', '-q', 'HEAD']); } catch { /* no commit yet */ }
    const base = head || run('git', ['commit-tree', tree, '-m', 'RIFF review snapshot'], { cwd: root, env: { ...process.env, GIT_AUTHOR_NAME: 'RIFF', GIT_AUTHOR_EMAIL: 'riff@localhost', GIT_COMMITTER_NAME: 'RIFF', GIT_COMMITTER_EMAIL: 'riff@localhost' } });
    // No checkout hook runs: the project's hooks are for its own checkouts.
    git(root, ['-c', `core.hooksPath=${path.join(folder, '.no-hooks')}`, 'worktree', 'add', '--detach', '--no-checkout', folder, base]);
    git(folder, ['read-tree', tree]);
    git(folder, ['checkout-index', '-a', '-q']);
    const link = frameworkDirFor(root);
    const target = frameworkTarget(root);
    if (target && !pathExists(path.join(folder, link))) symlinkSync(target, path.join(folder, link));
    return folder;
  } catch (error) {
    if (folder) { try { removeSnapshot(root, folder); } catch { /* best effort */ } }
    throw new Error(`could not create the review snapshot of tree ${String(tree).slice(0, 12)}: ${String(error.stderr || error.message).trim().split('\n')[0]}`);
  }
}
