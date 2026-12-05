import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { sweepAfterCompletion } from '../riff/lib/worktrees.mjs';
import { CLI, cleanup, fixture, fixturePhase, gitCommit, improvementPass, lifecycleFixture, linkedWorktree, proofFile, roadmapFixture, roots, runCli } from './helpers/cli.mjs';

test.after(cleanup);

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function repository() {
  const root = fixture();
  writeFileSync(path.join(root, '.gitignore'), '.home/\n.riff-data/\n');
  writeFileSync(path.join(root, 'README.md'), '# Fixture\n');
  git(root, 'add', '--', '.gitignore', 'README.md');
  assert.equal(gitCommit(root, '-m', 'Fixture baseline').status, 0);
  return root;
}

function detachedWorktree(root, name) {
  const worktree = path.join(path.dirname(root), `${path.basename(root)}-${name}`);
  roots.push(worktree);
  git(root, 'worktree', 'add', '-q', '--detach', worktree);
  return worktree;
}

function commitIn(worktree, file) {
  writeFileSync(path.join(worktree, file), `${file}\n`);
  git(worktree, 'add', '--', file);
  assert.equal(gitCommit(worktree, '-m', `Add ${file}`).status, 0);
}

const lines = (output) => output.trim().split('\n');
const facts = (root) => `${git(root, 'worktree', 'list', '--porcelain')}\n${git(root, 'branch', '--list')}`;

test('the sweep removes clean merged worktrees, prunes vanished ones and keeps each unfinished one with its reason', () => {
  const root = repository();
  const here = linkedWorktree(root, 'here');
  const done = linkedWorktree(root, 'done');
  const deadLock = linkedWorktree(root, 'dead-lock');
  const merged = detachedWorktree(root, 'detached-merged');
  const vanished = linkedWorktree(root, 'vanished');
  renameSync(vanished, `${vanished}-moved`);
  roots.push(`${vanished}-moved`);
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  mkdirSync(path.join(deadLock, '.riff-data'));
  writeFileSync(path.join(deadLock, '.riff-data', 'write.lock'), JSON.stringify({ pid: dead }));

  const kept = [
    ['untracked', (wt) => writeFileSync(path.join(wt, 'notes.txt'), 'draft\n'), 'uncommitted or untracked files'],
    ['modified', (wt) => writeFileSync(path.join(wt, 'README.md'), '# Changed\n'), 'uncommitted or untracked files'],
    ['unmerged', (wt) => commitIn(wt, 'feature.txt'), 'branch unmerged is not merged into main'],
    ['live-lock', (wt) => { mkdirSync(path.join(wt, '.riff-data')); writeFileSync(path.join(wt, '.riff-data', 'write.lock'), JSON.stringify({ pid: process.pid })); }, `RIFF lock held by live process ${process.pid}`],
    ['git-locked', (wt) => git(root, 'worktree', 'lock', '--reason', 'in use', wt), 'locked by git: in use'],
  ].map(([name, setup, reason]) => { const wt = linkedWorktree(root, name); setup(wt); return [wt, reason]; });
  const detached = detachedWorktree(root, 'detached-unmerged');
  commitIn(detached, 'lost.txt');
  kept.push([detached, /detached head [0-9a-f]{12} has commits not merged into main/], [here, 'the sweep runs from it']);

  const before = facts(root);
  const dry = runCli(here, 'worktree', 'sweep', '--dry-run');
  assert.equal(facts(root), before, 'a dry run changes nothing');
  assert.match(dry, /Dry run: nothing changed\.\n$/);
  const output = runCli(here, 'worktree', 'sweep');
  assert.deepEqual(lines(output), lines(dry).slice(0, -1).map((line) => line.replace(/^would (remove|prune|delete)/, (_, verb) => `${verb}d`)),'the dry run prints the same list');

  for (const line of [`removed worktree ${done}`, 'deleted branch done', `removed worktree ${deadLock}`, 'deleted branch dead-lock', `removed worktree ${merged}`, `pruned worktree entry ${vanished} (folder gone)`, 'deleted branch vanished']) {
    assert.ok(lines(output).includes(line), `missing line: ${line}\n${output}`);
  }
  for (const [wt, reason] of kept) {
    const line = lines(output).find((entry) => entry.startsWith(`kept worktree ${wt}: `));
    assert.ok(line, `${wt} is listed as kept\n${output}`);
    if (reason instanceof RegExp) assert.match(line, reason); else assert.equal(line, `kept worktree ${wt}: ${reason}`);
  }
  assert.doesNotMatch(output, new RegExp(`worktree ${root}\\b(?!-)`), 'the main checkout is never listed');
  const remaining = git(root, 'worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice(9)).sort();
  assert.deepEqual(remaining, [root, ...kept.map(([wt]) => wt)].sort());
  assert.deepEqual(git(root, 'branch', '--list', '--format=%(refname:short)').split('\n').sort(), ['git-locked', 'here', 'live-lock', 'main', 'modified', 'unmerged', 'untracked']);

  const doctor = spawnSync(process.execPath, [CLI, 'doctor'], { cwd: root, encoding: 'utf8', env: { ...process.env, HOME: path.join(root, '.home') } });
  assert.match(doctor.stdout, new RegExp(`worktrees: ${kept.length} leftover worktree\\(s\\)`));
  for (const [wt] of kept) assert.match(doctor.stdout, new RegExp(`${wt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} stays: `));
});

test('a merged remote branch is deleted only when the delivery policy allows pushing', () => {
  const root = repository();
  const remote = path.join(fixture(), 'remote.git');
  git(path.dirname(remote), 'init', '-q', '--bare', remote);
  git(root, 'remote', 'add', 'origin', remote);
  git(root, 'push', '-q', 'origin', 'main');
  const shipped = linkedWorktree(root, 'shipped');
  const diverged = linkedWorktree(root, 'diverged');
  git(root, 'push', '-q', 'origin', 'shipped');
  commitIn(diverged, 'remote-only.txt');
  git(diverged, 'push', '-q', 'origin', 'diverged');
  git(diverged, 'reset', '-q', '--hard', 'main');
  // Another clone pushes to a merged branch after the last fetch here: the tracking ref is stale.
  linkedWorktree(root, 'moved');
  git(root, 'push', '-q', 'origin', 'moved');
  const elsewhere = path.join(fixture(), 'elsewhere');
  git(path.dirname(elsewhere), 'clone', '-q', '--branch', 'moved', remote, elsewhere);
  commitIn(elsewhere, 'pushed-elsewhere.txt');
  git(elsewhere, 'push', '-q', 'origin', 'moved');

  git(root, 'config', 'finish.push', 'false');
  const refused = runCli(root, 'worktree', 'sweep', '--dry-run');
  assert.match(refused, /kept remote branch origin\/shipped: the delivery policy doesn't allow pushing \(git config finish\.push\)/);
  assert.match(refused, /kept remote branch origin\/diverged: not merged into main/);

  git(root, 'config', '--unset', 'finish.push');
  const output = runCli(root, 'worktree', 'sweep');
  assert.match(output, /^deleted remote branch origin\/shipped$/m);
  assert.match(output, /^kept remote branch origin\/diverged: not merged into main$/m);
  assert.match(output, /^kept remote branch origin\/moved: push refused: /m);
  assert.deepEqual(git(root, 'ls-remote', '--heads', 'origin').split('\n').map((line) => line.split('\t')[1]).sort(), ['refs/heads/diverged', 'refs/heads/main', 'refs/heads/moved']);
  assert.ok(!git(root, 'worktree', 'list').includes(shipped));
});

test('completing a phase sweeps the finished worktrees and leaves the dirty one', () => {
  const root = lifecycleFixture();
  roadmapFixture(root, [fixturePhase('a')]);
  runCli(root, 'wave', 'activate', 'a');
  const finished = linkedWorktree(root, 'finished');
  const busy = linkedWorktree(root, 'busy');
  writeFileSync(path.join(busy, 'wip.txt'), 'work in progress\n');
  const vanished = linkedWorktree(root, 'vanished');
  renameSync(vanished, `${vanished}-moved`);
  roots.push(`${vanished}-moved`);
  git(root, 'add', '--', 'ROADMAP.yaml');
  runCli(root, 'wave', 'validate', 'a', '--run', '--command', JSON.stringify(['node', '-e', 'console.log("pass")']), '--paths', '["ROADMAP.yaml"]');
  const proof = proofFile(root, 'functional', git(root, 'write-tree'));
  runCli(root, 'wave', 'review', 'a', '--type', 'functional', '--status', 'pass', '--summary', 'Reviewed', '--evidence', proof);
  improvementPass(root, 'a');
  assert.equal(gitCommit(root, '-m', 'Verified phase').status, 0);

  const output = runCli(root, 'wave', 'complete', 'a', '--commit', 'HEAD');
  assert.ok(output.indexOf('a completed') < output.indexOf('Worktree sweep:'), output);
  assert.match(output, new RegExp(`removed worktree ${finished}\n`));
  assert.match(output, new RegExp(`pruned worktree entry ${vanished} \\(folder gone\\)`));
  assert.match(output, new RegExp(`kept worktree ${busy}: uncommitted or untracked files`));
  const listed = git(root, 'worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice(9));
  assert.deepEqual(listed, [root, busy]);
  const stateDir = ['.riff-data', '.riff-codex-state'].find((dir) => { try { readFileSync(path.join(root, dir, 'state.json')); return true; } catch { return false; } });
  assert.equal(JSON.parse(readFileSync(path.join(root, stateDir, 'state.json'), 'utf8')).phases[0].status, 'completed');
});

test('a failing sweep after completion is a warning and never an error', () => {
  const written = [];
  const original = process.stderr.write;
  process.stderr.write = (chunk) => { written.push(String(chunk)); return true; };
  let result;
  try { result = sweepAfterCompletion('/nowhere', () => { throw new Error('git worktree list failed'); }); }
  finally { process.stderr.write = original; }
  assert.equal(result, false);
  assert.deepEqual(written, ['warning: the worktree sweep failed (the completion stands): git worktree list failed\n']);
});
