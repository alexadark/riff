# Worktree sweep

Phases and batches are built in linked Git worktrees. Once their work is merged, RIFF removes them and their branches without being asked (DEC-015). Work that isn't merged or isn't committed is never removed.

## Commands

- `riff worktree sweep` removes the finished worktrees and prints one line per removal, then one line per worktree or branch it keeps, with the reason.
- `riff worktree sweep --dry-run` prints the same list, each removal prefixed with `would`, and changes nothing.
- `riff wave complete` runs the sweep after it has saved the completion. A sweep failure prints a warning on standard error; the phase stays completed.
- `riff doctor` shows the number of leftover linked worktrees and, for each one, why it stays.

## What is removed

The target is the branch checked out in the main checkout. "Merged" means fully merged into that branch.

- A linked worktree with no uncommitted or untracked file, whose branch is merged, is removed with `git worktree remove`. Its local branch is then deleted with `git branch -d`, run from the main checkout.
- A detached worktree whose head is merged is removed the same way. It has no branch to delete.
- An entry whose folder no longer exists is pruned with `git worktree prune`. Its branch is deleted when it is merged.
- A remote branch with the same name as a deleted local branch is deleted only when it is merged too and the delivery policy allows pushing (`riff delivery`, Git setting `finish.push`). The deletion carries a lease on the commit last fetched: when the branch moved on the remote since, the remote refuses and the branch is listed as kept. Otherwise it is listed with the reason. The remote copy of the target branch is never touched.

## What stays

Each kept worktree is listed with one of these reasons:

- uncommitted or untracked files (ignored files don't count);
- a branch not merged into the target;
- a detached head with commits not merged into the target;
- a RIFF state lock (`write.lock` in the state folder) held by a live process, decided as `riff/lib/core/lock.mjs` decides it;
- a Git lock (`git worktree lock`);
- the sweep runs from it;
- Git refused the removal or the branch deletion, with Git's message.

The main checkout is never removed or listed. When the main checkout has no branch checked out, or the repository is bare, nothing is removed.

## Safety

Nothing is forced: no `--force` on `git worktree remove`, no `-D` on a branch. Git itself refuses a dirty worktree and an unmerged branch, so a worktree another session starts using between the check and the removal stays. The sweep also checks, just before removing a worktree, that its head hasn't moved since the plan was made.

The logic lives in `riff/lib/worktrees.mjs`.
