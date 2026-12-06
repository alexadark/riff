import { lstatSync } from 'node:fs';
import path from 'node:path';
import { now, run } from '../core/cli.mjs';
import { event } from '../core/events.mjs';
import { saveState } from '../core/state.mjs';
import { STOPPED_PHASE_STATES } from '../gates.mjs';
import { gitFiles, gitIn } from './park.mjs';

// Takes a phase id; the wave command reads the state and resolves the phase first.
export const takesPhase = true;

export const usage = { wave: [
    "riff wave restore phase-1   (puts back the work its stop kept under refs/riff/set-aside/phase-1)",
  ] };

const commitExists = (root, revision) => {
  try { run('git', ['rev-parse', '--verify', '-q', `${revision}^{commit}`], { cwd: root }); return true; } catch { return false; }
};
const present = (root, file) => { try { lstatSync(path.join(root, file)); return true; } catch { return false; } };

// Why each file the restore would write changed since the stop: it differs at HEAD from the commit of the stop, it
// has local changes (staged or not), or it exists while Git doesn't track it. Empty when every file is as the stop
// left it.
function changedSinceStop(root, files, stop) {
  if (!files.length) return [];
  const atHead = new Set(gitFiles(root, ['diff', '--name-only', '--no-renames', stop, 'HEAD', '--', ...files]));
  const local = new Set([...gitFiles(root, ['diff', '--cached', '--name-only', '--no-renames', '--', ...files]), ...gitFiles(root, ['diff', '--name-only', '--no-renames', '--', ...files])]);
  const tracked = new Set(gitFiles(root, ['ls-files', '--', ...files]));
  return files.flatMap((file) => {
    if (atHead.has(file)) return [`${file} differs at HEAD from the commit of the stop ${stop.slice(0, 12)}`];
    if (local.has(file)) return [`${file} has local changes`];
    if (!tracked.has(file) && present(root, file)) return [`${file} exists untracked`];
    return [];
  });
}

/**
 * `riff wave restore PHASE` puts back the work a stop kept (park.mjs, separateWork): the index of the phase's files
 * from the commit of its staged files, then the working tree from the commit of its working tree, so the staged,
 * unstaged and untracked files are each as they were at the stop. Work kept by an earlier version (one commit whose
 * parent is the commit of the stop) comes back in the index and the working tree from that commit.
 *
 * It takes a stopped phase (parked, blocked, awaiting) or an active phase whose kept work isn't restored yet (resumed
 * first). It checks every file before it writes any: when one changed since the stop, it changes nothing and names
 * it. No merge: the owner puts such a file back, or takes the work from the ref by hand. The ref stays, with its
 * reflog; the phase record says the work was restored and which files, so a later resume doesn't count them as
 * there before the phase. It writes no review or validation state.
 */
export function main({ root, state, id, phase }) {
  if (!STOPPED_PHASE_STATES.has(phase.status) && phase.status !== 'active') throw new Error(`${id} is ${phase.status}: riff wave restore takes a stopped phase (parked, blocked or awaiting), or an active phase whose kept work isn't restored yet`);
  const kept = phase.keptWork;
  if (!kept?.commit) throw new Error(`${id} has no kept work: no stop of it left work under refs/riff/set-aside/${id}`);
  if (kept.restored) throw new Error(`the kept work of ${id} was already restored at ${kept.restored.at}; ${kept.ref} still holds it`);
  const layered = Boolean(kept.staged);
  const source = layered ? kept.staged : kept.commit;
  if (!commitExists(root, kept.commit) || !commitExists(root, source)) throw new Error(`the kept work of ${id} (commit ${kept.commit.slice(0, 12)}) is no longer in this repository`);
  const stop = kept.head ?? run('git', ['rev-parse', `${kept.commit}^`], { cwd: root });
  const files = kept.moved ?? kept.files ?? [];
  const problems = changedSinceStop(root, files, stop);
  if (problems.length) throw new Error(`nothing of ${id} was restored: ${problems.join('; ')}. Put these files back as they were at the stop, or take the work from ${kept.ref} by hand`);
  const untracked = new Set(kept.untracked ?? []);
  const tracked = files.filter((file) => !untracked.has(file));
  if (tracked.length) gitIn(root, ['restore', `--source=${source}`, '--staged', '--worktree', '--', ...tracked]);
  if (layered && files.length) {
    const worktree = gitFiles(root, ['diff', '--name-only', '--no-renames', kept.staged, kept.commit, '--', ...files]);
    if (worktree.length) gitIn(root, ['restore', `--source=${kept.commit}`, '--worktree', '--', ...worktree]);
  }
  kept.restored = { at: now(), files };
  // Files the restore wrote are the phase's own, whatever an earlier record of the checkout says.
  if (phase.checkoutAtStart) {
    const mine = new Set(files);
    phase.checkoutAtStart.untracked = (phase.checkoutAtStart.untracked ?? []).filter((file) => !mine.has(file));
    phase.checkoutAtStart.changed = (phase.checkoutAtStart.changed ?? []).filter((entry) => !mine.has(entry.path));
  }
  saveState(root, state);
  event(root, 'phase_work_restored', { phase: id, ref: kept.ref, commit: kept.commit, files });
  process.stdout.write(`Restored the work of ${id} kept at ${kept.ref} (commit ${kept.commit.slice(0, 12)}): ${files.join(', ') || 'no file'}. The index holds its files as they were staged at the stop; the working tree holds its unstaged changes and untracked files.${phase.status === 'active' ? '' : ` ${id} stays ${phase.status}: resume it with riff wave resume ${id} --reason "...", or the owner completes it with --accept-risks.`}\n`);
}
