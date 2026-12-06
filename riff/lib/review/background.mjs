import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { clip, now, run, sha } from '../core/cli.mjs';
import { storeEvidence } from '../core/evidence.mjs';
import { event } from '../core/events.mjs';
import { withLockRetry } from '../core/lock.mjs';
import { pathsFor, stateDirFor, writeJson } from '../core/paths.mjs';
import { saveState, TERMINAL_PHASE_STATES } from '../core/state.mjs';
import { discoverySnapshot } from '../delivery-contract.mjs';
import { proofVerdict, requireValidation, reviewArtifact } from '../gates.mjs';
import { setAsidePhases } from '../phase-selection.mjs';
import { readRoadmap } from '../roadmap.mjs';
import { readRunContract } from '../run-contract.mjs';
import { awaitJob, currentRun, listJobs } from '../run.mjs';
import { localPath } from '../safety.mjs';
import { noteReviewRound } from './rounds.mjs';

// Background reviews (P-022, riff/references/background-reviews.md). With `review_mode: background` in the run
// contract, the functional review of a phase starts detached (`riff review run ... --detach`, a job of
// riff/lib/run.mjs), the phase is committed and completed with its review pending, and the build goes on. When the
// job ends, `riff wave complete PHASE --review FILE` attaches the receipt to the reviewed tree; a failed review
// appends a generated correction phase to the roadmap. Everything else stays blocking: the security review of a
// sensitive phase (DEC-018), the reviews of a generated correction phase (so corrections never pile up), and the
// review of the last open phase, which nothing could be built beside.

const BACKGROUND_TYPES = ['functional'];

const ROADMAP = 'ROADMAP.yaml';
const BLOCKING = new Set(['HIGH', 'CRITICAL']);

// The run contract's review mode; a project without a contract, or with an unreadable one, reviews blocking.
function reviewMode(root) {
  try { return readRunContract(root)?.review_mode ?? 'blocking'; } catch { return 'blocking'; }
}

// The generated correction phases of the roadmap, read from the raw phases: `[{ id, corrects }]`.
export function correctionPhases(root) {
  try {
    return readRoadmap(root).rawPhases.filter((phase) => phase.generated === true && typeof phase.corrects === 'string').map((phase) => ({ id: phase.id, corrects: phase.corrects }));
  } catch { return []; }
}

// The completed correction phase of `phase`, or null.
export function completedCorrection(root, state, phase) {
  const ids = new Set(correctionPhases(root).filter((entry) => entry.corrects === phase.id).map((entry) => entry.id));
  return state.phases.find((item) => ids.has(item.id) && item.status === 'completed')?.id ?? null;
}

// Whether the reviews `types` of `phase` may run in the background, its batch being `batch` (the ids of the
// phases reviewed with it). Cheap checks first: this runs for every gate verdict without a valid receipt.
export function backgroundEligible(root, state, phase, types, batch = [phase.id]) {
  if (!types.length || types.some((type) => !BACKGROUND_TYPES.includes(type)) || phase.sensitive) return false;
  const aside = setAsidePhases(state.phases);
  const otherOpen = state.phases.some((item) => !batch.includes(item.id) && !TERMINAL_PHASE_STATES.has(item.status) && !aside.has(item.id));
  if (!otherOpen || reviewMode(root) !== 'background') return false;
  return !correctionPhases(root).some((entry) => entry.id === phase.id);
}

// ---------- Jobs ----------

export const isBackgroundJob = (job) => job.kind === 'review' && Array.isArray(job.args) && job.args.includes('--detach');

// The results a finished review job printed: one entry per phase and type.
export function jobEntries(job) {
  try {
    const output = JSON.parse(readFileSync(path.join(job.dir, 'out'), 'utf8'));
    return Array.isArray(output?.reviews) ? output.reviews : [output];
  } catch { return []; }
}

// A record command stores the artifact as evidence under its hash (core/evidence.mjs): it was recorded once that
// file exists, even when a later round replaced the receipt.
export function artifactRecorded(root, entry) {
  const kind = entry.type === 'delivery' ? 'delivery' : ['functional', 'security'].includes(entry.type) && entry.phase ? `${entry.phase}-${entry.type}` : null;
  if (!kind) return true;
  let hash;
  try { hash = sha(readFileSync(path.join(root, entry.artifact))); } catch { return true; }
  return existsSync(path.join(root, stateDirFor(root), 'evidence', `${kind}-${hash}.json`));
}

// Whether `job` is a background review of `type` for phase `id` on `tree`. The one rule that ties a background job
// to what a phase waits for: the gates and lost reviews (backgroundJobFor) and the results offered for recording
// (awaitedResults) all compare type and tree through it.
const reviewsTree = (job, id, type, tree) => isBackgroundJob(job) && Array.isArray(job.phases) && job.phases.includes(id)
  && Array.isArray(job.types) && job.types.includes(type) && Boolean(tree) && job.candidate === tree;

// The background job that reviews `type` of `phase` on `tree` and whose verdict isn't recorded yet:
// `{ job, entry }` with `entry` null while it runs, or null when there is none (never started, recorded, or ended
// without a verdict).
export function backgroundJobFor(root, phase, type, tree, jobs = listJobs(root)) {
  const job = jobs.filter((item) => reviewsTree(item, phase.id, type, tree)).at(-1);
  if (!job) return null;
  if (job.status === 'running') return { job, entry: null };
  if (job.status !== 'finished') return null;
  const entry = jobEntries(job).find((item) => item.phase === phase.id && item.type === type && typeof item.artifact === 'string');
  return entry && !artifactRecorded(root, entry) ? { job, entry } : null;
}

// The results of a finished background job that a completed phase still waits for and that aren't recorded: the
// phase has a pending review of the entry's type, and its pending tree is the tree the job reviewed. Any other
// result is passed over: its phase has no such pending review (recorded since, or never pending), or waits for
// another tree (a later candidate replaced it). Nothing records it, and it is never proof for a tree.
export function awaitedResults(root, state, job) {
  if (!isBackgroundJob(job) || job.status !== 'finished') return [];
  return jobEntries(job).filter((entry) => {
    const phase = state.phases.find((item) => item.id === entry?.phase);
    const mark = phase?.status === 'completed' ? phase.reviewPending : null;
    return Boolean(mark?.types?.includes(entry.type)) && reviewsTree(job, phase.id, entry.type, mark.tree)
      && typeof entry.artifact === 'string' && !artifactRecorded(root, entry);
  });
}

// Whether the review `type` of `phase` on `tree` is pending in the background: the phase was completed with it
// pending, or, while the phase is active and may review in the background, its detached job is running or ended
// unrecorded. The gates read this (gates.mjs, proofVerdict); nothing else decides it.
export function pendingReview(root, state, phase, type, tree) {
  const mark = phase.reviewPending;
  if (mark?.tree === tree && mark.types?.includes(type)) return true;
  if (phase.status !== 'active') return false;
  const batch = state.phases.filter((item) => item.status === 'active').map((item) => item.id);
  return backgroundEligible(root, state, phase, [type], batch) && backgroundJobFor(root, phase, type, tree) !== null;
}

// `riff finish --wait-reviews`: waits for the background reviews of the open run that still run, without the
// lock, and records how long the build waited on them (`review_wait`, read by riff metrics).
export function waitForBackgroundReviews(root) {
  let runId = null;
  try { runId = currentRun(JSON.parse(readFileSync(pathsFor(root).state, 'utf8')))?.id ?? null; } catch { /* no state */ }
  const running = listJobs(root).filter((job) => isBackgroundJob(job) && job.status === 'running' && (!runId || job.run === runId));
  const started = Date.now();
  const ended = running.map((job) => awaitJob(root, job));
  const waitedMs = Date.now() - started;
  if (running.length) {
    withLockRetry(root, () => event(root, 'review_wait', { background: true, run: runId, jobs: running.map((job) => job.id), phases: [...new Set(running.flatMap((job) => job.phases))], waited_ms: waitedMs }));
  }
  process.stdout.write(`${JSON.stringify({ waited_seconds: Math.round(waitedMs / 1000), jobs: ended.map((job) => ({ id: job.id, phases: job.phases, types: job.types, status: job.status })) }, null, 2)}\n`);
}

// ---------- Recording a background verdict ----------

// `riff wave complete PHASE --review FILE`: attaches the verdict of a background review to the tree the phase was
// completed with. The artifact must be one `riff review run` wrote for that exact tree (gates.reviewArtifact); the
// receipt binds that tree, and a pass also needs the phase's validation of it. A pass clears the pending mark; a
// failure clears it too and appends a correction phase. The caller holds the lock.
export function recordBackgroundReview(root, state, phase, file) {
  const mark = phase.reviewPending;
  if (phase.status !== 'completed' || !mark) throw new Error(`${phase.id} has no review pending in the background; record the review of an active phase with riff wave review`);
  let supplied;
  try { supplied = JSON.parse(readFileSync(localPath(root, file), 'utf8')); } catch { throw new Error(`review artifact ${file} can't be read`); }
  const { type, status } = supplied ?? {};
  if (!mark.types.includes(type)) throw new Error(`${phase.id} has no ${type} review pending in the background (pending: ${mark.types.join(', ')})`);
  if (!['pass', 'fail'].includes(status)) throw new Error('review status must be pass or fail');
  const proof = reviewArtifact(root, file, mark.tree, type, status, state);
  if (status === 'pass') requireValidation(root, phase, mark.tree);
  const receipt = {
    version: 1, phase: phase.id, type, status, severity: null, candidate: mark.tree,
    evidence: storeEvidence(root, `${phase.id}-${type}`, proof.bytes), reviewer: proof.artifact.reviewer, summary: proof.artifact.summary,
    what_could_happen: null, affected: null, recommended_fix: null, decision_reason: null,
    reviewedAt: now(), model: null, reasoning: null, background: true, commit: phase.commit ?? null,
  };
  writeJson(localPath(root, path.join(pathsFor(root).receipts, `${phase.id}-${type}.json`)), receipt);
  noteReviewRound(phase, type, { candidate: mark.tree, status, summary: proof.artifact.summary, findings: proof.artifact.findings, at: proof.artifact.runAt ?? receipt.reviewedAt });
  state.reviews[type] = receipt;
  const left = mark.types.filter((item) => item !== type);
  if (left.length) mark.types = left;
  else delete phase.reviewPending;
  // The correction names the tree this review read, which the cleared mark no longer holds.
  const correction = status === 'fail' ? appendCorrection(root, state, phase, type, proof.artifact, mark.tree) : null;
  saveState(root, state);
  event(root, `${type}_review`, { phase: phase.id, status, severity: null, candidate: mark.tree, summary: receipt.summary, background: true });
  if (correction) event(root, 'correction_phase_added', { phase: correction.id, corrects: phase.id, review: type, done_when: correction.done_when.length, written: correction.written, dossier: correction.dossier });
  return { receipt, correction };
}

// ---------- The correction phase ----------

// The done_when lines of a correction: the blocking findings, else the criteria the review found unmet, else its
// summary.
function correctionCriteria(phase, type, artifact) {
  const findings = (artifact.findings ?? []).filter((finding) => BLOCKING.has(String(finding.severity).toUpperCase()));
  if (findings.length) return findings.map((finding) => clip(`${finding.title}${finding.location ? ` (${finding.location})` : ''} is fixed${finding.recommendation ? `: ${finding.recommendation}` : ''}`, 400));
  const unmet = (artifact.criteria ?? []).filter((entry) => entry.verdict === 'unmet');
  if (unmet.length) return unmet.map((entry) => clip(`The criterion of ${phase.id} holds: ${entry.text}`, 400));
  return [clip(`The ${type} review of ${phase.id} passes: ${artifact.summary ?? 'it failed without findings'}`, 400)];
}

// A new ID that no phase uses: the next number of the reviewed phase's numbering (P-022 gives P-027 when P-026 is
// the highest), else `<id>-fix`, then `<id>-fix-2` and so on.
function correctionId(ids, id) {
  const taken = new Set(ids);
  const match = /^(.*?)(\d+)$/.exec(id);
  if (match) {
    const [, prefix, digits] = match;
    const numbers = ids.map((item) => (item.startsWith(prefix) ? /^(\d+)$/.exec(item.slice(prefix.length))?.[1] : null)).filter(Boolean).map(Number);
    const next = `${prefix}${String(Math.max(...numbers) + 1).padStart(digits.length, '0')}`;
    if (!taken.has(next)) return next;
  }
  let candidate = `${id}-fix`;
  for (let count = 2; taken.has(candidate); count += 1) candidate = `${id}-fix-${count}`;
  return candidate;
}

// Appends `item` to the phases of ROADMAP.yaml. A block sequence gets the new item as text after its last item, so
// every existing byte stays as it was; another layout (a flow sequence, JSON, the phase-* form) is written again by
// the YAML library, which keeps comments but may change quoting and spacing. Returns how it was written.
function appendRoadmapPhase(root, item) {
  const file = pathsFor(root).roadmap;
  const text = readFileSync(file, 'utf8');
  const doc = YAML.parseDocument(text);
  const before = YAML.parse(text);
  const phases = doc.get('phases', true);
  if (YAML.isSeq(phases) && !phases.flow && phases.items.length) {
    const first = phases.items[0];
    const lineStart = text.lastIndexOf('\n', first.range[0] - 1) + 1;
    const dash = text.slice(lineStart, first.range[0]).indexOf('-');
    const end = phases.items.at(-1).range[1];
    const newline = text.indexOf('\n', Math.max(0, end - 1));
    const at = newline === -1 ? text.length : newline + 1;
    const block = YAML.stringify([item], { lineWidth: 0 }).trimEnd().split('\n').map((line) => `${' '.repeat(Math.max(0, dash))}${line}`).join('\n');
    const next = `${text.slice(0, at)}${at === text.length && !text.endsWith('\n') ? '\n' : ''}${block}\n${text.slice(at)}`;
    const after = YAML.parse(next);
    if (JSON.stringify(after.phases) === JSON.stringify([...before.phases, item])) {
      writeFileSync(file, next);
      return 'appended';
    }
  }
  if (YAML.isSeq(phases)) phases.add(doc.createNode(item));
  else {
    const { id, ...rest } = item;
    doc.set(`phase-${id}`, doc.createNode(rest));
  }
  writeFileSync(file, doc.toString({ lineWidth: 0 }));
  return 'rewritten';
}

// The dossier review of an enrolled project holds for the roadmap with the correction phase: a passing review of
// the snapshot just before the append is carried to the snapshot just after it (state.discovery.generated), and any
// other change makes it stale again (gates.mjs, proofVerdict). Returns whether it was carried.
function writeKeepingDossier(root, state, write) {
  let reviewed = null;
  if (state.discovery) {
    try {
      const snapshot = discoverySnapshot(root);
      if (state.discovery.digest === snapshot.digest && proofVerdict(root, state, { kind: 'discovery', tree: snapshot.digest }).valid) reviewed = snapshot.digest;
    } catch { /* a dossier already stale stays stale */ }
  }
  const written = write();
  if (!reviewed) return { written, dossier: false };
  const prior = state.discovery.generated;
  const digest = discoverySnapshot(root).digest;
  state.discovery.generated = { digest, reviewed: prior?.digest === reviewed ? prior.reviewed : reviewed, phases: [...(prior?.digest === reviewed ? prior.phases ?? [] : [])] };
  state.discovery.digest = digest;
  return { written, dossier: true };
}

const quietGit = (root, args) => { try { return run('git', args, { cwd: root }) || null; } catch { return null; } };

// The blob of the roadmap in HEAD, in the index and in the working tree; null where it is absent.
function roadmapBlobs(root) {
  return {
    head: quietGit(root, ['rev-parse', '-q', '--verify', `HEAD:${ROADMAP}`]),
    index: quietGit(root, ['ls-files', '-s', '--', ROADMAP])?.split(/\s+/)[1] ?? null,
    worktree: quietGit(root, ['hash-object', '--', ROADMAP]),
  };
}

// The phases of a parsed roadmap as `[id, phase]` pairs, in either layout, and the rest of the document.
function phaseEntries(doc) {
  if (Array.isArray(doc?.phases)) return { rest: { ...doc, phases: null }, phases: doc.phases.map((item) => [String(item?.id), item]) };
  const rest = {};
  const phases = [];
  for (const [key, value] of Object.entries(doc ?? {})) {
    if (/^phase-/i.test(key)) phases.push([key.replace(/^phase-/i, ''), value]);
    else rest[key] = value;
  }
  return { rest, phases };
}

// The roadmap blob RIFF staged at its latest correction append, or null.
function lastStagedRoadmap(state) {
  const staged = state.phases.map((item) => item.correction).filter((entry) => entry?.roadmap);
  return staged.sort((left, right) => String(left.at).localeCompare(String(right.at))).at(-1)?.roadmap ?? null;
}

// Whether every difference of the roadmap from HEAD, staged or not, is a correction phase RIFF generated, once
// `id` was appended. `before` holds the blobs just before that append: the index and the working tree each held
// HEAD's roadmap or the one RIFF wrote and staged at its last append (`phase.correction.roadmap`), so no other hand
// touched the file in between, a comment included. Then the phases are compared: HEAD's are all there, unchanged
// and in order, the rest of the document is HEAD's, and each phase after them is one RIFF appended (the
// `correction.id` of a phase of the state, or `id`) with `generated: true` and `corrects`.
function onlyGeneratedChanges(root, state, before, id) {
  const known = new Set([before.head, lastStagedRoadmap(state)].filter(Boolean));
  if (!before.head || !known.has(before.index) || !known.has(before.worktree)) return false;
  let head;
  let current;
  try {
    head = phaseEntries(YAML.parse(run('git', ['show', `HEAD:${ROADMAP}`], { cwd: root })));
    current = phaseEntries(YAML.parse(readFileSync(pathsFor(root).roadmap, 'utf8')));
  } catch { return false; }
  if (JSON.stringify(head.rest) !== JSON.stringify(current.rest) || current.phases.length < head.phases.length) return false;
  if (head.phases.some((entry, index) => JSON.stringify(entry) !== JSON.stringify(current.phases[index]))) return false;
  const generated = new Set([id, ...state.phases.map((item) => item.correction?.id).filter(Boolean)]);
  return current.phases.slice(head.phases.length).every(([key, item]) => generated.has(key) && item?.generated === true && typeof item.corrects === 'string');
}

// A failed background review appends one correction phase: a new stable ID, a dependency on the reviewed phase,
// the blocking findings as done_when, the same owns and verify lines, `generated: true` and `corrects`. Its outcome
// names `tree`, the tree the review read. The roadmap is then staged as a whole when its only differences from HEAD
// are correction phases RIFF generated (onlyGeneratedChanges), so two failures in a row stage both; with an edit
// RIFF didn't make, it stays as it is. The pilot then synchronizes it, has the roadmap committed and builds it like
// any phase. A generated phase is never corrected this way: its reviews are blocking, with the ordinary rounds and
// best attempt.
function appendCorrection(root, state, phase, type, artifact, tree) {
  if (correctionPhases(root).some((entry) => entry.id === phase.id)) return null;
  const raw = readRoadmap(root);
  const id = correctionId([...new Set([...state.phases.map((item) => item.id), ...raw.phases.map((item) => item.id)])], phase.id);
  const item = {
    id,
    title: `Correct ${phase.id} after its ${type} review`,
    outcome: `The blocking findings of the ${type} review of ${phase.id}, which ran in the background on tree ${String(tree ?? '').slice(0, 12)}, are fixed.`,
    priority: phase.priority ?? 'P1',
    depends_on: [phase.id],
    owns: [...(phase.owns ?? [])],
    done_when: correctionCriteria(phase, type, artifact),
    verify: [...(phase.verify ?? [])],
    generated: true,
    corrects: phase.id,
  };
  const before = roadmapBlobs(root);
  const { written, dossier } = writeKeepingDossier(root, state, () => appendRoadmapPhase(root, item));
  if (dossier) state.discovery.generated.phases.push(id);
  // A roadmap whose only changes are generated corrections is staged, so the pilot can have it committed before the
  // next activation. The blob staged is kept, so the next append knows the file holds only RIFF's own writes.
  const staged = onlyGeneratedChanges(root, state, before, id);
  if (staged) run('git', ['add', '--', ROADMAP], { cwd: root });
  phase.correction = { id, type, at: now(), ...(staged ? { roadmap: roadmapBlobs(root).index } : {}) };
  return { ...item, written, dossier, staged };
}
