import { lstatSync, mkdtempSync, readdirSync, readlinkSync, rmdirSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { now, optionRequired, run } from '../core/cli.mjs';
import { receiptFor } from '../core/evidence.mjs';
import { event } from '../core/events.mjs';
import { baseline } from '../core/git.mjs';
import { FRAMEWORK_DIR, LEGACY_FRAMEWORK_DIR, LEGACY_STATE_DIR, namesPath, STATE_DIR, stateDirFor } from '../core/paths.mjs';
import { activePhase, activePhases, markPhase } from '../core/state.mjs';
import { entriesIn, insideOwned } from '../gates.mjs';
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

// Git with literal pathspecs, so a file name is never read as a pattern.
export const gitIn = (root, args, options = {}) => run('git', ['--literal-pathspecs', ...args], { cwd: root, ...options });
// The NUL-separated output of a Git command that lists files, as an array; `-z` goes right after the subcommand.
export const gitFiles = (root, [command, ...args]) => gitIn(root, [command, '-z', ...args]).split('\0').filter(Boolean);

// RIFF's own folders are never a phase's work, also in a project that doesn't exclude them from Git.
function riffOwn(root, file) {
  return [stateDirFor(root), STATE_DIR, LEGACY_STATE_DIR, FRAMEWORK_DIR, LEGACY_FRAMEWORK_DIR].some((folder) => file === folder || file.startsWith(`${folder}/`));
}

// The staged blob and the working-tree hash of each file, null when it is absent there. A symbolic link is hashed
// as Git stores it, by the text of the link, never through its target.
function contentOf(root, files) {
  if (!files.length) return [];
  const staged = new Map(gitFiles(root, ['ls-files', '-s', '--', ...files]).map((line) => [line.slice(line.indexOf('\t') + 1), line.split(' ')[1]]));
  const kind = (file) => { try { const stat = lstatSync(path.join(root, file)); return stat.isSymbolicLink() ? 'link' : stat.isDirectory() ? null : 'file'; } catch { return null; } };
  const kinds = new Map(files.map((file) => [file, kind(file)]));
  const present = files.filter((file) => kinds.get(file) === 'file');
  const hashes = present.length ? gitIn(root, ['hash-object', '--stdin-paths'], { input: `${present.join('\n')}\n`, stdio: ['pipe', 'pipe', 'pipe'] }).split('\n') : [];
  const worktree = new Map(present.map((file, index) => [file, hashes[index]]));
  for (const file of files.filter((item) => kinds.get(item) === 'link')) {
    worktree.set(file, gitIn(root, ['hash-object', '--stdin'], { input: readlinkSync(path.join(root, file)), stdio: ['pipe', 'pipe', 'pipe'] }));
  }
  return files.map((file) => ({ path: file, staged: staged.get(file) ?? null, worktree: worktree.get(file) ?? null }));
}

// Tracked files that differ from HEAD (the empty tree before the first commit) in the index or the working tree.
function trackedChanges(root) {
  return [...new Set([...gitFiles(root, ['diff', '--cached', '--name-only', '--no-renames', baseline(root)]), ...gitFiles(root, ['diff', '--name-only', '--no-renames'])])].sort();
}

// Untracked files Git doesn't ignore. A nested repository, listed as a folder, is never a phase's work.
const untrackedFiles = (root) => gitFiles(root, ['ls-files', '--others', '--exclude-standard']).filter((file) => !file.endsWith('/') && !riffOwn(root, file));

/**
 * The checkout when a phase becomes active (`riff wave activate`, `riff wave resume`), recorded on the phase as
 * `checkoutAtStart`: `{ at, untracked, changed }`. `untracked` lists the files Git neither tracks nor ignores;
 * `changed` the tracked files that already differ from HEAD, each `{ path, staged, worktree }` with its staged blob
 * and working-tree hash. Neither is the phase's work. `mine` lists files that are the phase's own although they are
 * there already, the ones `riff wave restore` put back: they are left out. A phase without the record (activated by
 * an earlier version) has an unknown starting checkout.
 */
export function checkoutRecord(root, mine = []) {
  const own = new Set(mine);
  const changed = trackedChanges(root).filter((file) => !own.has(file) && !riffOwn(root, file));
  return { at: now(), untracked: untrackedFiles(root).filter((file) => !own.has(file)), changed: contentOf(root, changed) };
}

// The files a stopped phase may take out of the checkout: under its owned paths, and the files outside them that one
// of its own contract decisions names (the pilot counts those in its candidate too, pilot/table.mjs); without owned
// paths, every file when it runs alone (a phase without owned paths always does), else the paths of its recorded
// validation. Null when nothing. A note names a file only as a whole path (core/paths.mjs, namesPath).
function scopeOf(phase, alone) {
  if (phase.owns?.length) {
    const explained = (phase.decisions ?? []).filter((decision) => decision.type === 'contract').map((decision) => String(decision.note ?? ''));
    return (file) => phase.owns.some((entry) => insideOwned(file, entry)) || explained.some((note) => namesPath(note, file));
  }
  if (alone) return () => true;
  const paths = phase.validation?.allowedPaths ?? phase.allowedPaths ?? [];
  return paths.length ? (file) => paths.some((entry) => insideOwned(file, entry)) : null;
}

// A tree built in a temporary index: `prepare(env)` fills it, the result is its tree.
function treeFrom(root, prepare) {
  const folder = mkdtempSync(path.join(tmpdir(), 'riff-kept-work-'));
  const env = { ...process.env, GIT_INDEX_FILE: path.join(folder, 'index') };
  try { prepare(env); return gitIn(root, ['write-tree'], { env }); }
  finally { rmSync(folder, { recursive: true, force: true }); }
}

function commitTree(root, tree, parent, message) {
  const args = ['commit-tree', tree, '-p', parent, '-m', message];
  try { return run('git', args, { cwd: root }); }
  catch { return run('git', ['-c', 'user.name=RIFF', '-c', 'user.email=riff@localhost.invalid', ...args], { cwd: root }); }
}

// Removes untracked `files` whose content is the one kept in `commit`, then the folders that leaves empty. Returns the
// files it left because their content changed in the meantime.
function removeKeptUntracked(root, commit, files) {
  if (!files.length) return [];
  const kept = entriesIn(root, commit, files);
  const changed = [];
  for (const { path: file, worktree } of contentOf(root, files)) {
    if (!worktree || kept?.get(file) !== worktree) { changed.push(file); continue; }
    unlinkSync(path.join(root, file));
    for (let folder = path.dirname(file); folder !== '.' && folder !== ''; folder = path.dirname(folder)) {
      try { if (readdirSync(path.join(root, folder)).length) break; rmdirSync(path.join(root, folder)); } catch { break; }
    }
  }
  return changed;
}

/**
 * The work of a stopped phase leaves the checkout when the run goes on without it: in a batch, so the other phases
 * don't commit its rejected work, and alone when the stop sets it aside for the run (`setAside`), so the next phase
 * starts from HEAD and the run can reach its final report. A phase stopped alone without being set aside keeps it.
 *
 * The phase's work is, inside its scope (scopeOf: its owned paths and the files its own contract decisions name, or
 * everything for a phase without owned paths): the tracked files that differ from HEAD, staged or not, except
 * those that already differed when the phase started and still hold the recorded content; and the untracked files
 * Git doesn't ignore that weren't there when it started (`checkoutAtStart`). Without that record no untracked file is
 * the phase's: they stay and are named. Ignored files are never touched.
 *
 * It is kept as two commits before anything leaves: `staged`, the HEAD tree with the phase's files as staged, whose
 * parent is HEAD (the commit of the stop), and `commit`, the HEAD tree with the phase's files as in the working tree,
 * untracked ones included, whose parent is `staged`. keptWorkRef points to `commit`. riff wave restore puts back the
 * index from the first and the working tree from the second.
 *
 * Then the tracked files go back to HEAD in the index and the working tree, and each untracked file whose content is
 * the kept one is removed, with the folders that leaves empty. Files another active phase owns and files a contract
 * decision of another active phase names stay where they are: `left` lists them, and the pre-commit gate and the
 * pilot name them (gates.stoppedWorkInCandidate).
 *
 * `exclude` names files that stay out of the kept commits and in the checkout as they are, such as the file a
 * blocking finding is about: the pre-commit gate still refuses it, and the saved ref never holds it.
 *
 * Returns `{ kept, untouched, unknown, unrecorded, withheld }`: `kept` is the record stored as `phase.keptWork`, or null when
 * no work was kept; `untouched` the tracked files left because they already differed at the start; `unknown` the
 * untracked files left because the start of the phase wasn't recorded, and `unrecorded` the tracked files moved
 * without that record; `withheld` the files of the phase's work left out by `exclude`. Null when the work stays in the
 * checkout.
 */
export function separateWork(root, state, phase, status, setAside, { exclude = [] } = {}) {
  const others = activePhases(state).filter((item) => item.id !== phase.id);
  const alone = !others.length;
  if (alone && !setAside) return null;
  const inScope = scopeOf(phase, alone);
  if (!inScope) return null;
  // Before the first commit there is no commit of the stop to keep the work on: it stays.
  let head;
  try { head = run('git', ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: root }); } catch { return null; }
  const start = phase.checkoutAtStart ?? null;
  const unstaged = new Set(gitFiles(root, ['diff', '--name-only', '--no-renames']));
  const excluded = new Set(exclude);
  let tracked = trackedChanges(root).filter((file) => inScope(file) && !riffOwn(root, file));
  const withheld = tracked.filter((file) => excluded.has(file));
  tracked = tracked.filter((file) => !excluded.has(file));
  const recorded = new Map((start?.changed ?? []).map((entry) => [entry.path, entry]));
  const untouched = contentOf(root, tracked.filter((file) => recorded.has(file)))
    .filter((entry) => entry.staged === recorded.get(entry.path).staged && entry.worktree === recorded.get(entry.path).worktree).map((entry) => entry.path);
  tracked = tracked.filter((file) => !untouched.includes(file));
  // A path deleted in the index and written again is listed as untracked too: it stays one tracked file of the
  // phase, kept with its staged deletion and its new content.
  const listed = untrackedFiles(root);
  const rewritten = new Set(listed.filter((file) => tracked.includes(file)));
  const untracked = listed.filter((file) => inScope(file) && !rewritten.has(file));
  const known = Array.isArray(start?.untracked) ? new Set(start.untracked) : null;
  const fresh = known ? untracked.filter((file) => !known.has(file)) : [];
  withheld.push(...fresh.filter((file) => excluded.has(file)));
  const created = fresh.filter((file) => !excluded.has(file));
  const unknown = known ? [] : untracked;
  const files = [...tracked, ...created].sort();
  withheld.sort();
  if (!files.length) return { kept: null, untouched, unknown, unrecorded: [], withheld };
  const shared = (file) => others.some((item) => (item.owns ?? []).some((entry) => insideOwned(file, entry))
    || (item.decisions ?? []).some((decision) => decision.type === 'contract' && namesPath(decision.note, file)));
  const left = files.filter(shared);
  const moved = files.filter((file) => !left.includes(file));
  const index = tracked.length ? gitFiles(root, ['ls-files', '-s', '--', ...tracked]) : [];
  const inIndex = new Set(index.map((line) => line.slice(line.indexOf('\t') + 1)));
  const zero = '0'.repeat(head.length);
  const stagedTree = treeFrom(root, (env) => {
    gitIn(root, ['read-tree', head], { env });
    const entries = [...index, ...tracked.filter((file) => !inIndex.has(file)).map((file) => `0 ${zero}\t${file}`)];
    if (entries.length) gitIn(root, ['update-index', '--index-info'], { env, input: `${entries.join('\n')}\n`, stdio: ['pipe', 'pipe', 'pipe'] });
  });
  const worktreeFiles = [...tracked.filter((file) => unstaged.has(file) || rewritten.has(file)), ...created];
  const tree = worktreeFiles.length ? treeFrom(root, (env) => {
    gitIn(root, ['read-tree', stagedTree], { env });
    gitIn(root, ['add', '-A', '--', ...worktreeFiles], { env });
  }) : stagedTree;
  const message = `RIFF kept the work of ${phase.id} when it was ${status}`;
  const staged = commitTree(root, stagedTree, head, `${message}: its staged files`);
  const commit = commitTree(root, tree, staged, `${message}: its working tree, untracked files included`);
  const ref = keptWorkRef(phase.id);
  run('git', ['update-ref', '--create-reflog', '-m', message, ref, commit], { cwd: root });
  const movedTracked = moved.filter((file) => !created.includes(file));
  if (movedTracked.length) gitIn(root, ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...movedTracked]);
  const changed = removeKeptUntracked(root, commit, moved.filter((file) => created.includes(file)));
  return {
    kept: { ref, commit, staged, head, tree, stagedTree, files, moved: moved.filter((file) => !changed.includes(file)), left: [...left, ...changed], untracked: created, alone, at: now() },
    untouched, unknown, unrecorded: start ? [] : movedTracked, withheld,
  };
}

// What a stop says about the work it kept and the files it left.
export function separationText(id, { kept, untouched, unknown, unrecorded, withheld = [] }) {
  const out = [];
  if (kept) {
    out.push(`The staged work of ${id} is kept at ${kept.ref} (commit ${kept.commit.slice(0, 12)}, with its unstaged changes and untracked files; HEAD at the stop ${kept.head.slice(0, 12)}).${kept.moved.length ? ` Its files left the ${kept.alone ? 'checkout, which is back at HEAD for them' : 'shared candidate'}: ${kept.moved.join(', ')}.` : ''}${kept.left.length ? ` Left in the checkout, to take out by hand before the next commit: ${kept.left.join(', ')}.` : ''}`);
  }
  if (withheld.length) out.push(`Left in the checkout and out of the kept commit, as the blocking finding is about it: ${withheld.join(', ')}. Fix it by hand; the pre-commit gate refuses it until then.`);
  if (untouched.length) out.push(`Left as they were when ${id} started: ${untouched.join(', ')}.`);
  if (unknown.length) out.push(`Left untracked, as RIFF has no record of the checkout when ${id} started: ${unknown.join(', ')}.`);
  if (unrecorded.length) out.push(`Without that record, a tracked change made before ${id} started can't be told from its work: check ${unrecorded.join(', ')} in the kept commit.`);
  if (kept) out.push(`To get the work back, when resuming ${id} or before the owner accepts it: riff wave restore ${id}`);
  return out.length ? `${out.join('\n')}\n` : '';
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
  const separated = separateWork(root, state, phase, status, Boolean(blockerKind));
  const kept = separated?.kept ?? null;
  if (kept) phase.keptWork = kept;
  markPhase(root, state, phase, status, reason, blockerKind);
  if (kept) event(root, 'phase_work_kept', { phase: id, ref: kept.ref, commit: kept.commit, staged: kept.staged, moved: kept.moved, left: kept.left, untracked: kept.untracked });
  if (separated) process.stdout.write(separationText(id, separated));
  if (!blockerKind) { process.stdout.write(`${id} is ${status}.\n`); return; }
  const dependents = dependentsOf(state.phases, id);
  event(root, 'phases_set_aside', { phase: id, kind: blockerKind, dependents });
  process.stdout.write(`${id} is ${status} and set aside for this run${dependents.length ? ` with the phases that depend on it: ${dependents.join(', ')}` : ''}. riff next goes on with the other ready phases.\n`);
}

export function main(context) {
  stopPhase(context, 'parked');
}
