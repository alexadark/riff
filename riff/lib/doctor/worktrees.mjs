import { existsSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { otherWorktrees } from '../core/git.mjs';
import { readJson, STATE_DIR } from '../core/paths.mjs';
import { OLD_STATE_DIR } from '../install/migrate.mjs';
import { isReviewSnapshot } from '../review/snapshot.mjs';
import { leftoverWorktrees } from '../worktrees.mjs';

// A linked worktree holding a copy of this checkout's state with an active phase makes its
// pre-commit hook ask for review receipts a batch worker can't produce.
export function copiedWorktreeStates(root) {
  const notes = [];
  let worktrees = [];
  try { worktrees = otherWorktrees(root); } catch { return notes; }
  for (const worktree of worktrees.filter((item) => !isReviewSnapshot(item))) {
    try {
      const file = [STATE_DIR, OLD_STATE_DIR].map((dir) => path.join(worktree, dir, 'state.json')).find((candidate) => existsSync(candidate));
      if (!file || lstatSync(path.dirname(file)).isSymbolicLink()) continue;
      const active = (readJson(file).phases ?? []).filter((phase) => phase.status === 'active').map((phase) => phase.id);
      if (active.length) notes.push(`linked worktree ${worktree} holds RIFF state with active phase ${active.join(', ')}: its commits need review receipts. Remove that copy if the worktree is a batch worker; keep it only if it runs the whole phase, then bring it back with riff state import`);
    } catch { /* unreadable worktree state is that checkout's own business */ }
  }
  return notes;
}

export const order = 130;

export function check(context) {
  const { root, add } = context;
  for (const note of copiedWorktreeStates(root)) add('warn', 'worktree state', note);
  // Every linked worktree still on disk or registered, and why the sweep leaves it.
  let leftovers;
  try { leftovers = leftoverWorktrees(root); } catch (error) { add('warn', 'worktrees', `could not list them: ${String(error.message).split('\n')[0]}`); return; }
  add('ok', 'worktrees', `${leftovers.length} leftover worktree(s)`);
  for (const { path: worktree, reason } of leftovers) add('ok', 'worktrees', `${worktree} stays: ${reason}`);
}
