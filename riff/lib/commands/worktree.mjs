import { fail, parseOptions } from '../core/cli.mjs';
import { gitRoot } from '../core/git.mjs';
import { sweepWorktrees } from '../worktrees.mjs';

export const usage = [
  "riff worktree sweep [--dry-run]",
];

export function main(tokens) {
  try {
    const [action, ...rest] = tokens;
    if (action !== 'sweep') throw new Error(`unknown worktree action: ${action ?? '(none)'}; use riff worktree sweep [--dry-run]`);
    const options = parseOptions(rest);
    const dryRun = options.dry_run === true;
    const lines = sweepWorktrees(gitRoot(), { dryRun });
    process.stdout.write(lines.length ? lines.map((line) => `${line}\n`).join('') : 'No linked worktree to sweep.\n');
    if (dryRun) process.stdout.write('Dry run: nothing changed.\n');
  } catch (error) { fail(error.message); }
}
