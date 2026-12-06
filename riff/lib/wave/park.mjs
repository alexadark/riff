import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { now, optionRequired, run } from '../core/cli.mjs';
import { receiptFor } from '../core/evidence.mjs';
import { event } from '../core/events.mjs';
import { candidateTree } from '../core/git.mjs';
import { activePhase, activePhases, markPhase } from '../core/state.mjs';
import { insideOwned } from '../gates.mjs';
import { dependentsOf } from '../phase-selection.mjs';
import { failedRounds } from '../review/rounds.mjs';

// Takes a phase id; the wave command reads the state and resolves the phase first.
export const takesPhase = true;

export const usage = { wave: [
    "riff wave park phase-1 --kind validation-failure --reason \"Formal retry failed\"",
  ] };

export const LOOP_STOP_KINDS = new Set(['credentials-or-access', 'third-party-verification', 'destructive-target', 'validation-failure']);

export function phaseFailedValidation(state, phase) {
  // The phase's own record wins: another phase validating later replaces only state.lastValidation.
  if ((phase.validation?.phase ?? phase.id) === phase.id && phase.validation?.status === 'fail') return phase.validation;
  if (state.lastValidation?.phase === phase.id && state.lastValidation?.status === 'fail') return state.lastValidation;
  return null;
}

export function loopStopKind(root, state, phase, options) {
  const kind = String(options.kind ?? '');
  if (!LOOP_STOP_KINDS.has(kind)) {
    throw new Error(`loop mode may stop only with --kind ${[...LOOP_STOP_KINDS].join(', ')}`);
  }
  if (kind === 'validation-failure') {
    const validationFailed = Boolean(phaseFailedValidation(state, phase));
    const reviewFailed = ['functional', 'security'].some((type) => receiptFor(root, phase, type)?.status === 'fail' || failedRounds(phase, type) > 0);
    if (!validationFailed && !reviewFailed) throw new Error('validation-failure requires a recorded failed validation or review for this phase');
  }
  return kind;
}

// The ref that keeps the work of a stopped phase once it has left the checkout.
export const keptWorkRef = (id) => `refs/riff/set-aside/${id}`;

const gitFiles = (root, args) => run('git', [...args, '-z'], { cwd: root }).split('\0').filter(Boolean);

// The staged tree with the working-tree content of `files`: tracked files whose changes aren't staged.
function treeWithWorktree(root, staged, files) {
  const folder = mkdtempSync(path.join(tmpdir(), 'riff-kept-work-'));
  const env = { ...process.env, GIT_INDEX_FILE: path.join(folder, 'index') };
  try {
    run('git', ['read-tree', staged], { cwd: root, env });
    run('git', ['add', '-A', '--', ...files], { cwd: root, env });
    return run('git', ['write-tree'], { cwd: root, env });
  } finally { rmSync(folder, { recursive: true, force: true }); }
}

// The work of a stopped phase leaves the checkout when the run goes on without it: in a batch, so the other phases
// don't commit its rejected work, and alone when the stop sets it aside for the run (`setAside`), so the next phase
// starts from HEAD and the run can reach its final report. The work is first kept as a commit under keptWorkRef:
// the staged tree, with the unstaged changes of the phase's owned files. Then the index and working tree of those
// files go back to HEAD. Files another active phase owns and files a contract decision of another active phase
// names stay where they are: `keptWork.left` lists them, and the pre-commit gate and the pilot name them
// (gates.stoppedWorkInCandidate). Null when nothing is separated: stopped alone without being set aside, no owned
// paths, or no change under them.
function separateWork(root, state, phase, status, setAside) {
  const others = activePhases(state).filter((item) => item.id !== phase.id);
  if ((!others.length && !setAside) || !phase.owns?.length) return null;
  const staged = candidateTree(root);
  const head = run('git', ['rev-parse', 'HEAD'], { cwd: root });
  const owned = (file) => phase.owns.some((entry) => insideOwned(file, entry));
  const unstaged = gitFiles(root, ['diff', '--name-only']).filter(owned);
  const files = [...new Set([...gitFiles(root, ['diff', '--name-only', '--no-renames', `${head}^{tree}`, staged]).filter(owned), ...unstaged])].sort();
  if (!files.length) return null;
  const shared = (file) => others.some((item) => (item.owns ?? []).some((entry) => insideOwned(file, entry))
    || (item.decisions ?? []).some((decision) => decision.type === 'contract' && String(decision.note ?? '').includes(file)));
  const left = files.filter(shared);
  const moved = files.filter((file) => !left.includes(file));
  const tree = unstaged.length ? treeWithWorktree(root, staged, unstaged) : staged;
  const message = `RIFF kept the work of ${phase.id} when it was ${status}`;
  const args = ['commit-tree', tree, '-p', head, '-m', message];
  let commit;
  try { commit = run('git', args, { cwd: root }); }
  catch { commit = run('git', ['-c', 'user.name=RIFF', '-c', 'user.email=riff@localhost.invalid', ...args], { cwd: root }); }
  const ref = keptWorkRef(phase.id);
  run('git', ['update-ref', '--create-reflog', '-m', message, ref, commit], { cwd: root });
  if (moved.length) run('git', ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...moved], { cwd: root });
  return { ref, commit, tree, files, moved, left, alone: !others.length, at: now() };
}

// Park, block and await stop the active phase the same way; only the status differs. A stop with a recorded
// blocker kind sets the phase aside for the run with every phase that depends on it (phase-selection.mjs,
// setAsidePhases): the run goes on with the other ready phases, and the final report lists them. The work of a phase
// stopped in a batch, or set aside for the run, leaves the checkout (separateWork); a phase stopped alone without
// a blocker kind keeps its work staged.
export function stopPhase({ root, state, options, autonomy, id, phase }, status) {
  activePhase(state, phase);
  const blockerKind = autonomy === 'loop' ? loopStopKind(root, state, phase, options) : options.kind ?? null;
  const reason = optionRequired(options, 'reason');
  const kept = separateWork(root, state, phase, status, Boolean(blockerKind));
  if (kept) phase.keptWork = kept;
  markPhase(root, state, phase, status, reason, blockerKind);
  if (kept) {
    event(root, 'phase_work_kept', { phase: id, ref: kept.ref, commit: kept.commit, moved: kept.moved, left: kept.left });
    process.stdout.write(`The staged work of ${id} is kept at ${kept.ref} (commit ${kept.commit.slice(0, 12)}).${kept.moved.length ? ` Its files left the ${kept.alone ? 'checkout, which is back at HEAD for them' : 'shared candidate'}: ${kept.moved.join(', ')}.` : ''}${kept.left.length ? ` Left in the candidate, to take out by hand before the next commit: ${kept.left.join(', ')}.` : ''}\nTo get it back when resuming ${id}: git restore --source=${kept.ref} --staged --worktree -- ${phase.owns.join(' ')}\n`);
  }
  if (!blockerKind) { process.stdout.write(`${id} is ${status}.\n`); return; }
  const dependents = dependentsOf(state.phases, id);
  event(root, 'phases_set_aside', { phase: id, kind: blockerKind, dependents });
  process.stdout.write(`${id} is ${status} and set aside for this run${dependents.length ? ` with the phases that depend on it: ${dependents.join(', ')}` : ''}. riff next goes on with the other ready phases.\n`);
}

export function main(context) {
  stopPhase(context, 'parked');
}
