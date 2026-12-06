import { existsSync, readFileSync } from 'node:fs';
import { run, sha } from './core/cli.mjs';
import { evidenceValid, receiptFor } from './core/evidence.mjs';
import { baseline } from './core/git.mjs';
import { stateDirFor } from './core/paths.mjs';
import { readState, TERMINAL_PHASE_STATES } from './core/state.mjs';
// dashboard.mjs imports proofVerdict from this module; the cycle is safe because neither runs code on import.
import { observationList } from './dashboard.mjs';
import { DISCOVERY_MANIFEST, discoverySnapshot } from './delivery-contract.mjs';
import { improvementPassError } from './improvements.mjs';
import { setAsidePhases } from './phase-selection.mjs';
import { writtenArtifact } from './review/artifact.mjs';
import { completedCorrection, pendingReview } from './review/background.mjs';
import { REVIEW_TYPES } from './review/prompt.mjs';
import { readRunContract } from './run-contract.mjs';
import { inside, localPath } from './safety.mjs';

const BLOCKING = ['HIGH', 'CRITICAL'];
const blocking = (findings) => findings.some((finding) => BLOCKING.includes(String(finding.severity).toUpperCase()));

// ---------- Validity of recorded proof ----------

/**
 * Whether recorded proof holds for a tree. Every gate asks this one function: completion with or without
 * `--accept-risks`, the pre-commit hook, `finish`, `wave resume`, `status` and the dashboard data module.
 *
 * In: the project root, the state and `{ kind, tree, phase }`.
 * - `kind` 'validation', 'functional' or 'security', with `phase`: the phase's executed validation, or its
 *   review receipt (`receipts/<phase>-<type>.json`). `tree` is the commit or staged tree to deliver. When it
 *   differs from the validated tree only in planning documents (`planningDocuments`), the proof recorded for
 *   the validated tree holds. A review type the owner waived when accepting residual risks
 *   (`phase.acceptance`, source 'owner') holds for the completed commit; one the pilot waived when keeping the
 *   best attempt (source 'best-attempt') holds for the accepted tree, before and after its commit.
 * - `kind` 'discovery': the stored dossier review, `tree` being the snapshot digest.
 * - `kind` 'delivery': the stored final delivery review, `tree` being the HEAD tree.
 *
 * Background reviews (P-022, review/background.mjs) add two verdicts for a review type:
 * - pending: the review of this tree runs in the background, or ended and isn't recorded yet. `valid` is false and
 *   `pending` true. The commit (pre-commit hook) and the completion pass on it, the completion marking the phase
 *   with its review pending; `riff finish --check` refuses it (checkTerminalPhaseEvidence); the dashboard, `riff
 *   status` and the pilot read it as not valid, and the pilot as pending.
 * - corrected: the review of this tree failed in the background and the generated correction phase that corrects
 *   it is completed. `valid` is true and `corrected` names that phase. Until then the failure doesn't hold.
 * The security review of a sensitive phase is never pending: background reviews are functional only.
 * - `kind` 'discovery' also holds for a snapshot that differs from the reviewed one only by generated correction
 *   phases RIFF appended (`state.discovery.generated`).
 *
 * Out: `{ valid, reason, tree, files, waived, pending, corrected }`. `reason` says why the proof doesn't hold (null
 * when it does), `tree` is the tree whose proof was read, `files` the planning documents that differ from it,
 * `waived` marks an owner waiver, `pending` a review running in the background, `corrected` the completed
 * correction phase of a failed background review (or null).
 *
 * It writes nothing; it reads the receipts, the evidence files they name, the detached jobs and, for a planning
 * difference, Git. Recording new proof binds it to the exact candidate instead: see `requireValidation` and
 * `reviewArtifact`.
 */
export function proofVerdict(root, state, { kind, tree, phase = null }) {
  if (kind === 'discovery' || kind === 'delivery') {
    const receipt = kind === 'discovery' ? state.discovery?.review : state.deliveryReview;
    const generated = kind === 'discovery' ? state.discovery?.generated : null;
    const reason = storedReviewError(root, receipt, kind, generated?.digest === tree ? generated.reviewed : tree);
    return { valid: !reason, reason, tree, files: [], waived: false, pending: false, corrected: null };
  }
  return phaseVerdict(root, state, phase, kind, evidenceTreeFor(root, state, phase, tree));
}

// Every proof a phase needs for `tree`, in gate order: the validation, then each required review type.
// `failure` is the first verdict that doesn't hold and isn't pending, with its `kind`, or null; `pending` lists the
// review types pending in the background; `tree` and `files` as above. A caller that delivers, rather than commits
// or completes, refuses a pending review too.
// `types` lists the review types required for `tree` (requiredReviewTypes).
export function phaseProof(root, state, phase, tree) {
  const evidence = evidenceTreeFor(root, state, phase, tree);
  const types = requiredReviewTypes(root, phase, tree);
  const pending = [];
  for (const kind of ['validation', ...types]) {
    const verdict = phaseVerdict(root, state, phase, kind, evidence);
    if (verdict.pending) { pending.push(kind); continue; }
    if (!verdict.valid) return { ...evidence, types, pending, failure: { kind, ...verdict } };
  }
  return { ...evidence, types, pending, failure: null };
}

function phaseVerdict(root, state, phase, kind, { tree, files }) {
  const result = (reason, extra = {}) => ({ valid: !reason, reason, tree, files, waived: false, pending: false, corrected: null, ...extra });
  if (kind === 'validation') return result(validationError(root, phase, tree));
  if (waivedByAcceptance(phase, kind, tree)) return result(null, { waived: true });
  const receipt = receiptFor(root, phase, kind);
  const error = receiptError(root, receipt, kind, tree);
  if (!error) return result(null);
  const background = receipt?.background === true && receipt.status === 'fail' && receipt.candidate === tree;
  if (background || phase.reviewPending?.tree === tree) {
    const corrected = completedCorrection(root, state, phase);
    if (corrected) return result(null, { corrected });
  }
  if (background) return result(`its ${kind} review failed in the background and its correction phase ${phase.correction?.id ?? '(not added yet)'} is not completed`, { background: true });
  if (pendingReview(root, state, phase, kind, tree)) return { ...result(`its ${kind} review runs in the background and is not recorded yet`), valid: false, pending: true };
  return result(error);
}

function validationError(root, phase, tree) {
  const validation = phase.validation;
  if (!validation || validation.status !== 'pass' || !validation.executed || validation.candidate !== tree || !evidenceValid(root, validation.evidence)) return 'a successful executed validation for this exact candidate is required';
  if (!evidenceValid(root, validation.verification)) return 'verification report is missing or changed';
  if (phase.verificationRequired && (!validation.verification || validation.verification.verdict !== 'PASS')) return 'this phase requires passing verification evidence';
  return null;
}

function waivedByAcceptance(phase, type, tree) {
  const acceptance = phase.acceptance;
  if (!(acceptance?.waived ?? []).some((entry) => entry.type === type)) return false;
  if (acceptance.source === 'owner') return phase.status === 'completed' && acceptance.commit === phase.commit;
  return acceptance.source === 'best-attempt' && acceptance.tree === tree && ['active', 'completed'].includes(phase.status);
}

function receiptError(root, receipt, type, tree) {
  if (!receipt || receipt.status !== 'pass' || receipt.candidate !== tree || !evidenceValid(root, receipt.evidence)) return `a passing ${type} receipt with intact evidence for this exact tree is required`;
  return null;
}

// Dossier and delivery reviews also re-read the stored artifact.
function storedReviewError(root, receipt, type, candidate) {
  const error = receipt?.type === type ? receiptError(root, receipt, type, candidate) : `a passing ${type} review is required`;
  if (error) return error;
  try {
    const artifact = JSON.parse(readFileSync(localPath(root, receipt.evidence.path), 'utf8'));
    if (artifact.version === 1 && artifact.candidate === candidate && artifact.type === type && artifact.status === 'pass'
      && typeof artifact.reviewer?.id === 'string' && artifact.reviewer.id.trim() && artifact.reviewer.independent === true
      && Array.isArray(artifact.evidence) && artifact.evidence.length > 0 && artifact.evidence.every((item) => typeof item === 'string' && item.trim())
      && Array.isArray(artifact.findings) && !blocking(artifact.findings)) return null;
  } catch { /* unreadable */ }
  return `the stored ${type} review artifact is incomplete or changed`;
}

// The same check as proofVerdict, for a stored review receipt the caller already holds.
export function storedReviewValid(root, receipt, type, candidate) {
  return !storedReviewError(root, receipt, type, candidate);
}

// ---------- Recording new proof ----------

// Binding a new review needs a validation of this exact candidate: no planning-document allowance here.
export function requireValidation(root, phase, candidate) {
  const error = validationError(root, phase, candidate);
  if (error) throw new Error(error);
  return phase.validation;
}

const nativeFallbackRefusal = (root, type) => `a ${type} review written by a native subagent ("reviewedBy": "native-subagent") is no longer recorded. When no known reviewer CLI can run, declare one: a reviewer profile with "via": "command" under reviewers.roles.${type} in ${stateDirFor(root)}/config.json (references/reviewers.md, section "Declared reviewers"), then run riff review run again`;

// A review artifact a record command may accept. For the review types of `riff review run`, it must be a file
// that command wrote, unchanged: its SHA-256 recorded in the state (`review_artifacts`, see
// review/artifact.mjs). Receipts recorded before the hashes existed keep their stored copies and stay valid
// through proofVerdict; only new recordings need a recorded hash. The record commands pass the state they
// hold under the lock and save it, so a hash still pending is recorded with the receipt.
export function reviewArtifact(root, file, candidate, type, status, state = null) {
  const bytes = readFileSync(localPath(root, file));
  const artifact = JSON.parse(bytes);
  if (artifact.version !== 1 || artifact.candidate !== candidate || artifact.type !== type || artifact.status !== status || typeof artifact.reviewer?.id !== 'string' || !artifact.reviewer.id.trim() || artifact.reviewer.independent !== true || !Array.isArray(artifact.evidence) || !artifact.evidence.length || artifact.evidence.some((item) => typeof item !== 'string' || !item.trim()) || !Array.isArray(artifact.findings)) throw new Error('review artifact needs current candidate, matching type/status, independent reviewer identity, evidence and findings');
  if (status === 'pass' && blocking(artifact.findings)) throw new Error('passing review cannot contain blocking findings');
  const hash = sha(bytes);
  if (REVIEW_TYPES.includes(type)) {
    if (artifact.reviewedBy === 'native-subagent') throw new Error(nativeFallbackRefusal(root, type));
    const reviews = `${stateDirFor(root)}/reviews`;
    if (artifact.reviewedBy !== 'riff review run' || !inside(localPath(root, reviews), localPath(root, file))) throw new Error(`${type} review artifact must be the file riff review run wrote under ${reviews}/`);
    if (!writtenArtifact(root, state ?? readState(root), hash)) throw new Error(`${type} review artifact ${file} is not a file riff review run wrote in this project, or it changed since: its SHA-256 is not recorded. Run riff review run and record the file it prints, unchanged`);
  }
  return { artifact, bytes, hash };
}

// ---------- Discovery ----------

export function discoveryEnrolled(root, state) {
  if (state.discovery) return true;
  try { return existsSync(localPath(root, DISCOVERY_MANIFEST)); }
  catch { return true; }
}

export function discoveryGate(root, state) {
  if (!discoveryEnrolled(root, state)) return null;
  let snapshot;
  try { snapshot = discoverySnapshot(root); }
  catch (error) { throw new Error(`enrolled project discovery is invalid: ${error.message}`); }
  if (!state.discovery) throw new Error('enrolled project requires discovery snapshot and independent review before activation');
  if (state.discovery.manifest !== DISCOVERY_MANIFEST || state.discovery.digest !== snapshot.digest) throw new Error('discovery snapshot is stale; run discovery snapshot and obtain a fresh review');
  if (!proofVerdict(root, state, { kind: 'discovery', tree: snapshot.digest }).valid) throw new Error('enrolled project requires an intact passing discovery review');
  return snapshot;
}

export function currentDiscovery(root, state) {
  if (!discoveryEnrolled(root, state)) return null;
  const snapshot = discoverySnapshot(root);
  return { snapshot, stale: !state.discovery || state.discovery.digest !== snapshot.digest || !proofVerdict(root, state, { kind: 'discovery', tree: snapshot.digest }).valid };
}

// ---------- Planning documents ----------

// Planning documents: the files of the recorded dossier snapshot in a project with a manifest, else
// PROJECT.md and ROADMAP.yaml. Never a pattern: a file that changes behavior must not pass as planning.
export function planningDocuments(root, state) {
  if (!discoveryEnrolled(root, state)) return ['PROJECT.md', 'ROADMAP.yaml'];
  return Array.isArray(state.discovery?.files) ? state.discovery.files.filter((file) => typeof file === 'string') : [];
}

// Paths that differ between two trees, both sides of a rename included; null when Git can't compare them.
function changedFiles(root, from, to) {
  try { return run('git', ['diff', '--name-only', '--no-renames', '-z', from, to], { cwd: root }).split('\0').filter(Boolean); }
  catch { return null; }
}

// The tree whose recorded validation and reviews hold for `tree`: the validated tree when the two differ
// only in planning documents (`files` lists them), else `tree` itself, which then needs its own evidence.
export function evidenceTreeFor(root, state, phase, tree) {
  const validated = phase.validation?.candidate;
  if (!validated || validated === tree) return { tree, files: [] };
  const files = changedFiles(root, validated, tree);
  const planning = new Set(planningDocuments(root, state));
  return files?.length && files.every((file) => planning.has(file)) ? { tree: validated, files } : { tree, files: [] };
}

// ---------- Other completion gates ----------

export function pendingObservationError(state) {
  const observations = observationList(state).filter((finding) => finding.status === 'pending');
  // Only HIGH and CRITICAL observations block completion; lower ones stay listed in the dashboard.
  for (const finding of observations) {
    const severity = String(finding.severity ?? 'INFO').toUpperCase();
    if (BLOCKING.includes(severity)) return `pending ${severity} observation ${finding.id} blocks completion`;
  }
  return null;
}

export function requireEnrolledCompletionGates(root, state, phase) {
  if (!discoveryEnrolled(root, state)) return;
  discoveryGate(root, state);
  const observationError = pendingObservationError(state);
  if (observationError) throw new Error(observationError);
}

// The improvement pass is due on the last open phase. Phases set aside for the run (a stop with a recorded blocker
// kind and its dependents) don't count as open: a run that ends with some set aside still gets its pass.
export function improvementPassMissing(state, phase) {
  // The phase being completed no longer holds its dependents aside.
  const aside = setAsidePhases(state.phases.map((item) => (item.id === phase.id ? { ...item, status: 'completed' } : item)));
  return improvementPassError({ ...state, phases: state.phases.filter((item) => item.id === phase.id || !aside.has(item.id)) }, phase);
}

export function requireImprovementPass(state, phase) {
  const error = improvementPassMissing(state, phase);
  if (error) throw new Error(error);
}

// ---------- Review types a candidate needs ----------

// The rule of the phase alone: functional always, security when the phase is sensitive. A phase completed before
// its required types were recorded (`requiredReviews`) keeps this rule.
export const reviewTypesFor = (phase) => (phase.sensitive ? ['functional', 'security'] : ['functional']);

// A path declared sensitive in the run contract is a prefix at a path boundary: `src/billing` covers
// `src/billing/charge.js`, not `src/billing-docs.md`.
export const underPrefix = (file, prefix) => {
  const base = prefix.replace(/\/+$/, '');
  return file === base || file.startsWith(`${base}/`);
};

// The one rule for the review types a candidate needs, read by the pilot (routing.reviewsFor) and every gate:
// functional always, security when the phase is sensitive or when the candidate changes a file under a path of the
// run contract's `sensitive_paths`. `changed` lists the files the candidate changes since the phase started.
export function reviewTypesForChange(phase, changed, sensitivePaths) {
  const types = reviewTypesFor(phase);
  if (types.includes('security') || !sensitivePaths?.length) return types;
  return changed.some((file) => sensitivePaths.some((prefix) => underPrefix(file, prefix))) ? [...types, 'security'] : types;
}

// The review types `phase` needs for `tree`. A completed phase keeps the types recorded at its completion, or the
// phase rule when it was completed before they were recorded, so no earlier completion fails afterwards. Otherwise
// the files `tree` changes since the phase's starting point are compared with the run contract's `sensitive_paths`;
// Git is read only when the contract declares some and the phase isn't sensitive already.
export function requiredReviewTypes(root, phase, tree) {
  if (phase.status === 'completed') return Array.isArray(phase.requiredReviews) ? phase.requiredReviews : reviewTypesFor(phase);
  if (phase.sensitive || !phase.baseCommit || !tree) return reviewTypesFor(phase);
  const sensitivePaths = readRunContract(root)?.sensitive_paths ?? [];
  if (!sensitivePaths.length) return reviewTypesFor(phase);
  const changed = changedFiles(root, `${phase.baseCommit}^{tree}`, tree);
  // Git can't compare the trees: the candidate may touch any path, so security is required.
  return changed === null ? [...reviewTypesFor(phase), 'security'] : reviewTypesForChange(phase, changed, sensitivePaths);
}

// ---------- Work of a stopped phase ----------

export const STOPPED_PHASE_STATES = new Set(['parked', 'blocked', 'awaiting_human']);

// Whether `file` is under an owned path; a phase may own the whole tree, written `.`.
export const insideOwned = (file, entry) => {
  const owned = String(entry).replace(/\\/g, '/').replace(/^(\.\/+)+/, '').replace(/\/+$/, '');
  return owned === '' || owned === '.' || file === owned || file.startsWith(`${owned}/`);
};

// The entry of each of `files` in a tree or commit: path to object id. Null when Git can't read it.
export function entriesIn(root, revision, files) {
  try {
    return new Map(run('git', ['--literal-pathspecs', 'ls-tree', '-r', '-z', revision, '--', ...files], { cwd: root }).split('\0').filter(Boolean)
      .map((line) => [line.slice(line.indexOf('\t') + 1), line.split('\t')[0].split(' ')[2]]));
  } catch { return null; }
}

// Among `changed`, the files a stop kept (`keptWork.moved`) that `tree` holds as they were kept, staged or in the
// working tree (park.mjs, separateWork). A file deleted in both counts too.
function keptWorkIn(root, kept, tree, changed) {
  const mine = new Set(kept.moved ?? []);
  const candidates = changed.filter((file) => mine.has(file));
  if (!candidates.length) return [];
  const current = entriesIn(root, tree, candidates);
  const sources = [kept.staged, kept.commit].filter(Boolean).map((revision) => entriesIn(root, revision, candidates)).filter(Boolean);
  if (!current) return [];
  return candidates.filter((file) => sources.some((source) => source.get(file) === current.get(file)));
}

// The work of stopped phases (parked, blocked, awaiting) that a commit of `tree` would carry: for each such phase,
// the files `tree` changes against HEAD under its owned paths and outside the owned paths of the active phases,
// and the files the stopping command left in the candidate because another active phase shares them
// (`keptWork.left`). Outside owned paths (a phase without any, or a file a contract decision of the phase named) its
// work is told apart by what its stop kept: the files `tree` holds as they were kept.
// `[{ phase, files, ref }]`, `ref` naming where the stopping command kept its work, or null.
// The pre-commit gate refuses such a tree and the pilot names it.
export function stoppedWorkInCandidate(root, state, tree) {
  const stopped = state.phases.filter((phase) => STOPPED_PHASE_STATES.has(phase.status) && (phase.owns?.length || phase.keptWork?.moved?.length));
  if (!stopped.length || !tree) return [];
  const active = state.phases.filter((phase) => phase.status === 'active').flatMap((phase) => phase.owns ?? []);
  const changed = changedFiles(root, baseline(root), tree);
  if (changed === null) return [];
  const free = changed.filter((file) => !active.some((entry) => insideOwned(file, entry)));
  return stopped.flatMap((phase) => {
    const left = new Set(phase.keptWork?.left ?? []);
    // Under its owned paths any change is its work; elsewhere (a file one of its contract decisions named, or any
    // file of a phase without owned paths) only a file the tree holds as its stop kept it.
    const owned = phase.owns?.length ? changed.filter((file) => left.has(file) || (phase.owns.some((entry) => insideOwned(file, entry)) && free.includes(file))) : [];
    const kept = phase.keptWork?.moved?.length ? keptWorkIn(root, phase.keptWork, tree, free.filter((file) => !owned.includes(file))) : [];
    const files = [...owned, ...kept];
    return files.length ? [{ phase: phase.id, files, ref: phase.keptWork?.ref ?? null }] : [];
  });
}

// What a stopped phase's work in the candidate is and how to take it out, from one entry of stoppedWorkInCandidate.
export function stoppedWorkText({ phase, files, ref }) {
  const list = files.slice(0, 10);
  const out = ref ? `git restore --source=HEAD --staged --worktree -- ${list.join(' ')} (its work stays kept at ${ref})` : `git stash push -- ${list.join(' ')}, which keeps it for later`;
  return `the staged candidate still holds the work of ${phase}, which is stopped (${list.join(', ')}): take it out with ${out}`;
}

// One sentence per stopped phase whose work `tree` still carries, or null when there is none.
export function stoppedWorkError(root, state, tree) {
  const found = stoppedWorkInCandidate(root, state, tree);
  return found.length ? found.map(stoppedWorkText).join('; ') : null;
}

// Every finished phase keeps its proof. Phases set aside for the run (a stop with a recorded blocker kind and its
// dependents) may remain; any other unfinished phase refuses. A review pending in the background refuses, and so
// does one that failed there while its correction phase isn't completed.
export function checkTerminalPhaseEvidence(root, state) {
  const aside = setAsidePhases(state.phases);
  if (state.phases.some((phase) => !TERMINAL_PHASE_STATES.has(phase.status) && !aside.has(phase.id))) throw new Error('unfinished phases remain');
  for (const phase of state.phases.filter((phase) => phase.status === 'completed')) {
    const { failure, pending } = phaseProof(root, state, phase, run('git', ['rev-parse', `${phase.commit}^{tree}`], { cwd: root }));
    if (failure?.background) throw new Error(`phase ${phase.id}: ${failure.reason}`);
    if (failure) throw new Error(failure.kind === 'validation' ? failure.reason : `phase ${phase.id} lacks intact ${failure.kind} evidence`);
    if (pending.length) throw new Error(`phase ${phase.id}: its ${pending.join(' and ')} review runs in the background and is not recorded yet; wait for it (riff finish --wait-reviews), then record it as riff next says`);
    run('git', ['merge-base', '--is-ancestor', phase.commit, 'HEAD'], { cwd: root });
  }
}
