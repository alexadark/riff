import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { run } from './core/cli.mjs';
import { stateDirFor } from './core/paths.mjs';
import { deliveryPolicy } from './commands/delivery.mjs';
import { isReviewSnapshot, removeSnapshot, snapshotAlive } from './review/snapshot.mjs';

// Removes the linked worktrees that are finished: clean, and with a branch (or detached head) fully merged into
// the branch of the main checkout. Nothing is forced: git refuses a dirty worktree and `branch -d` refuses an
// unmerged branch, so a worktree another session starts using between the check and the removal stays.

const git = (cwd, args) => run('git', args, { cwd });

function tryGit(cwd, args) {
  try { return { ok: true, out: git(cwd, args) }; }
  catch (error) { return { ok: false, error: String(error.stderr || error.message).trim().split('\n')[0] }; }
}

const real = (target) => { try { return realpathSync(target); } catch { return path.resolve(target); } };

// Entries of `git worktree list --porcelain`, the main checkout first.
export function listWorktrees(root) {
  return git(root, ['worktree', 'list', '--porcelain']).split('\n\n').filter((block) => block.trim()).map((block) => {
    const entry = {};
    for (const line of block.split('\n')) {
      const [key, ...rest] = line.split(' ');
      const value = rest.join(' ');
      if (key === 'worktree') entry.path = value;
      else if (key === 'HEAD') entry.head = value;
      else if (key === 'branch') entry.branch = value.replace(/^refs\/heads\//, '');
      else if (['detached', 'bare'].includes(key)) entry[key] = true;
      else if (['locked', 'prunable'].includes(key)) entry[key] = value || true;
    }
    return entry;
  });
}

// A RIFF state write lock in the worktree whose process is still alive, read the way core/lock.mjs decides it:
// a probe with signal 0, where only ESRCH means the process is gone.
export function liveRiffLock(worktree) {
  const dir = stateDirFor(worktree);
  const file = path.join(worktree, dir, 'write.lock');
  if (!existsSync(file)) return null;
  let pid;
  try { pid = JSON.parse(readFileSync(file, 'utf8')).pid; } catch { return `unreadable RIFF lock ${path.join(dir, 'write.lock')}`; }
  if (!Number.isInteger(pid) || pid <= 0) return `invalid RIFF lock ${path.join(dir, 'write.lock')}`;
  try { process.kill(pid, 0); return `RIFF lock held by live process ${pid}`; }
  catch (error) { return error.code === 'ESRCH' ? null : `RIFF lock held by live process ${pid}`; }
}

const merged = (cwd, commit, target) => tryGit(cwd, ['merge-base', '--is-ancestor', commit, target]).ok;

// The remote branches that carry a local branch's name: its upstream when it has the same name, else every
// remote that has a tracking ref of that name. The target branch is never one of them.
function remoteBranches(main, branch, target) {
  if (branch === target) return [];
  const remotes = tryGit(main, ['remote']).out?.split('\n').filter(Boolean) ?? [];
  return remotes.map((remote) => ({ remote, branch, ref: `refs/remotes/${remote}/${branch}` }))
    .map((item) => ({ ...item, sha: tryGit(main, ['rev-parse', '--verify', '--quiet', item.ref]).out?.trim() }))
    .filter((item) => item.sha);
}

// Decides what a sweep does, without changing anything. Each item is a removal or a kept entry with its reason.
export function sweepPlan(root) {
  const entries = listWorktrees(root);
  const [main, ...linked] = entries;
  const here = real(root);
  const items = [];
  if (!main || main.bare || !main.branch) {
    const reason = !main || main.bare ? 'the repository has no main checkout' : 'the main checkout has no branch checked out';
    for (const entry of linked) items.push({ kind: 'keep', path: entry.path, reason });
    return { main: main?.path ?? null, target: null, items };
  }
  const target = main.branch;
  const targetRef = `refs/heads/${target}`;
  const mainPath = main.path;
  let policy;
  const pushAllowed = () => {
    policy ??= deliveryPolicy(root);
    return policy.push.value;
  };
  const branchItems = (branch) => {
    if (!branch || !merged(mainPath, `refs/heads/${branch}`, targetRef)) return [];
    const result = [{ kind: 'delete-branch', branch }];
    for (const remote of remoteBranches(mainPath, branch, target)) {
      if (!merged(mainPath, remote.ref, targetRef)) result.push({ kind: 'keep-remote', ...remote, reason: `not merged into ${target}` });
      else if (!pushAllowed()) result.push({ kind: 'keep-remote', ...remote, reason: `the delivery policy doesn't allow pushing (${policy.push.source})` });
      else result.push({ kind: 'delete-remote', ...remote });
    }
    return result;
  };
  for (const entry of linked) {
    // The snapshot a background review reads is no phase worktree: left alone while its review runs, removed once
    // its process is gone (review/snapshot.mjs).
    if (isReviewSnapshot(entry.path)) {
      if (!existsSync(entry.path) || !snapshotAlive(entry.path)) items.push({ kind: 'remove-snapshot', path: entry.path });
      continue;
    }
    const keep = (reason) => items.push({ kind: 'keep', path: entry.path, reason });
    if (!existsSync(entry.path)) {
      if (entry.locked) { keep('folder gone, but locked by git'); continue; }
      items.push({ kind: 'prune', path: entry.path }, ...branchItems(entry.branch));
      continue;
    }
    if (real(entry.path) === here) { keep('the sweep runs from it'); continue; }
    if (entry.locked) { keep(`locked by git${entry.locked === true ? '' : `: ${entry.locked}`}`); continue; }
    const lock = liveRiffLock(entry.path);
    if (lock) { keep(lock); continue; }
    const status = tryGit(entry.path, ['status', '--porcelain', '--untracked-files=all']);
    if (!status.ok) { keep(`unreadable: ${status.error}`); continue; }
    if (status.out) { keep('uncommitted or untracked files'); continue; }
    if (entry.branch && !merged(mainPath, `refs/heads/${entry.branch}`, targetRef)) { keep(`branch ${entry.branch} is not merged into ${target}`); continue; }
    if (!entry.branch && !merged(mainPath, entry.head, targetRef)) { keep(`detached head ${entry.head.slice(0, 12)} has commits not merged into ${target}`); continue; }
    items.push({ kind: 'remove', path: entry.path, head: entry.head }, ...branchItems(entry.branch));
  }
  return { main: mainPath, target, items };
}

export function itemLine(item, dryRun = false) {
  const would = dryRun ? 'would ' : '';
  switch (item.kind) {
    case 'remove': return `${would}${dryRun ? 'remove' : 'removed'} worktree ${item.path}`;
    case 'remove-snapshot': return `${would}${dryRun ? 'remove' : 'removed'} review snapshot ${item.path} (its review process is gone)`;
    case 'prune': return `${would}${dryRun ? 'prune' : 'pruned'} worktree entry ${item.path} (folder gone)`;
    case 'delete-branch': return `${would}${dryRun ? 'delete' : 'deleted'} branch ${item.branch}`;
    case 'delete-remote': return `${would}${dryRun ? 'delete' : 'deleted'} remote branch ${item.remote}/${item.branch}`;
    case 'keep-remote': return `kept remote branch ${item.remote}/${item.branch}: ${item.reason}`;
    case 'keep-branch': return `kept branch ${item.branch}: ${item.reason}`;
    default: return `kept worktree ${item.path}: ${item.reason}`;
  }
}

// Carries out a plan. A step git refuses becomes a kept entry with git's reason; the steps that depend on it
// (the branch of a worktree that stays) are skipped.
function execute(plan) {
  const done = [];
  let skipBranch = null;
  for (const item of plan.items) {
    if (item.kind === 'remove') {
      skipBranch = null;
      const head = tryGit(item.path, ['rev-parse', 'HEAD']);
      const result = head.ok && head.out === item.head
        ? tryGit(plan.main, ['worktree', 'remove', item.path])
        : { ok: false, error: 'its head moved during the sweep' };
      if (result.ok) done.push(item);
      else { done.push({ kind: 'keep', path: item.path, reason: `git refused: ${result.error}` }); skipBranch = true; }
    } else if (item.kind === 'remove-snapshot') {
      skipBranch = null;
      try { removeSnapshot(plan.main, item.path); done.push(item); }
      catch (error) { done.push({ kind: 'keep', path: item.path, reason: `could not remove it: ${String(error.message).split('\n')[0]}` }); }
    } else if (item.kind === 'prune') {
      skipBranch = null;
      const result = tryGit(plan.main, ['worktree', 'prune']);
      if (result.ok && !listWorktrees(plan.main).some((entry) => entry.path === item.path)) done.push(item);
      else { done.push({ kind: 'keep', path: item.path, reason: `git didn't prune it${result.ok ? '' : `: ${result.error}`}` }); skipBranch = true; }
    } else if (item.kind === 'delete-branch') {
      if (skipBranch) continue;
      const result = tryGit(plan.main, ['branch', '-d', item.branch]);
      if (result.ok) done.push(item);
      else { done.push({ kind: 'keep-branch', branch: item.branch, reason: `git refused: ${result.error}` }); skipBranch = true; }
    } else if (item.kind === 'delete-remote') {
      if (skipBranch) continue;
      // The tracking ref is only as fresh as the last fetch. The lease makes the remote refuse the deletion
      // when the branch moved since, so commits pushed from elsewhere are never deleted.
      const result = tryGit(plan.main, ['push', '--quiet', `--force-with-lease=refs/heads/${item.branch}:${item.sha}`, item.remote, `:refs/heads/${item.branch}`]);
      done.push(result.ok ? item : { ...item, kind: 'keep-remote', reason: `push refused: ${result.error}` });
    } else if (!(item.kind === 'keep-remote' && skipBranch)) done.push(item);
  }
  return done;
}

// Runs the sweep from root (or only plans it with dryRun) and returns the printed lines.
export function sweepWorktrees(root, { dryRun = false } = {}) {
  const plan = sweepPlan(root);
  const items = dryRun ? plan.items : execute(plan);
  return items.map((item) => itemLine(item, dryRun));
}

// The leftover linked worktrees of the repository and why each one stays, for riff doctor.
export function leftoverWorktrees(root) {
  return sweepPlan(root).items.filter((item) => ['keep', 'remove', 'prune'].includes(item.kind)).map((item) => ({
    path: item.path,
    reason: item.kind === 'keep' ? item.reason
      : item.kind === 'remove' ? 'clean and merged; riff worktree sweep removes it'
        : 'folder gone; riff worktree sweep prunes the entry',
  }));
}

// Called by riff wave complete once the completion is saved: a failing sweep is a warning, never an error.
export function sweepAfterCompletion(root, sweep = sweepWorktrees) {
  try {
    const lines = sweep(root);
    if (lines.length) process.stdout.write(`Worktree sweep:\n${lines.map((line) => `  ${line}\n`).join('')}`);
    return true;
  } catch (error) {
    process.stderr.write(`warning: the worktree sweep failed (the completion stands): ${String(error.message).split('\n')[0]}\n`);
    return false;
  }
}
