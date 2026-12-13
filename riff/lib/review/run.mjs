import { now } from '../core/cli.mjs';
import { event } from '../core/events.mjs';
import { candidateTree } from '../core/git.mjs';
import { isLockBusy, LOCK_BUSY_EXIT, withLockWithin } from '../core/lock.mjs';
import { pathsFor, readJson, stateDirFor, writeJson } from '../core/paths.mjs';
import { phaseById, readState, saveState } from '../core/state.mjs';
import { localPath } from '../safety.mjs';
import { mergeWrittenArtifacts, noteWrittenArtifact, toArtifact } from './artifact.mjs';
import { runReviewChain } from './chain.mjs';
import { SEVERITY_ORDER } from './output.mjs';
import { buildPrompt } from './prompt.mjs';
import { noteReviewRound, reviewLimits } from './rounds.mjs';
import { createSnapshot, removeSnapshot } from './snapshot.mjs';
import { deliveryTarget } from './targets/delivery.mjs';
import { discoveryTarget } from './targets/discovery.mjs';
import { phaseTarget } from './targets/phase.mjs';
import { quickTarget } from './targets/quick.mjs';

export const REVIEW_READY = 'RIFF_REVIEW_TARGET_READY';
// Set by a detached `riff review run` for its review children: read the candidate from a snapshot.
export const REVIEW_SNAPSHOT_ENV = 'RIFF_REVIEW_SNAPSHOT';

// How long a finished review waits for the state lock. Competing state writes take milliseconds; a holder past
// this is a validation or another long command, and the artifact stays recordable through its pending hash.
const REVIEW_LOCK_WAIT_MS = 10_000;

// Events are appended one line at a time; when the lock stays busy, the review still leaves its event.
function lockedEvent(root, type, data) {
  try { withLockWithin(root, REVIEW_LOCK_WAIT_MS, () => event(root, type, data)); }
  catch (error) { if (!isLockBusy(error)) throw error; event(root, type, { ...data, lockBusy: true }); }
}

// Resolve what the reviewer judges, refusing a run the existing record commands would reject anyway.
export function reviewTarget(root, state, type, options) {
  if (type === 'discovery') return discoveryTarget(root, state, options);
  const candidate = candidateTree(root);
  if (type === 'delivery') return deliveryTarget(root, state, candidate);
  if (!options.phase && state.activeWave?.batch?.length) throw new Error(`several phases are active (${state.activeWave.batch.join(', ')}); pass --phase ID or --phase ${state.activeWave.batch.join(',')}`);
  const requested = options.phase ?? state.activeWave?.phase ?? null;
  if (!requested && !options.quick) throw new Error('no active phase; pass --phase ID, or --quick for an advisory review of a quick change');
  if (!requested) return quickTarget(root, candidate);
  return phaseTarget(root, state, type, requested, candidate);
}

// A reviewer ID reads `<via>:<model>@<label>`. The via never holds a colon and the label never holds an at sign, but
// a model can hold either (`vendor-model:cloud`): the via ends at the first colon, the label starts after the
// last at sign.
export function parseReviewerId(id) {
  const text = String(id ?? '');
  const colon = text.indexOf(':');
  const at = text.lastIndexOf('@');
  if (colon <= 0 || at <= colon + 1 || at === text.length - 1) throw new Error(`invalid reviewer id ${text}`);
  return { via: text.slice(0, colon), model: text.slice(colon + 1, at), label: text.slice(at + 1) };
}

export function reviewRecordCommand(type, target, artifact, file) {
  if (target.advisory) return null;
  const quote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;
  if (type === 'discovery') return `riff discovery review --evidence ${file}`;
  if (type === 'delivery') return `riff finish --review ${file}`;
  const { via, model, label } = parseReviewerId(artifact.reviewer.id);
  const parts = ['riff wave review', target.phase, '--type', type, '--status', artifact.status, '--summary', quote(artifact.summary), '--evidence', file, '--model', quote(`${via}:${model}`), '--reasoning', /^[\w.-]+$/.test(label) ? label : quote(label)];
  if (type === 'security') {
    parts.push('--severity', artifact.findings.map((finding) => finding.severity).sort((a, b) => SEVERITY_ORDER.indexOf(b) - SEVERITY_ORDER.indexOf(a))[0] ?? 'INFO');
    if (artifact.status === 'fail') parts.push('--what-could-happen', quote('<from findings>'), '--affected', quote('<from findings>'), '--recommended-fix', quote('<from findings>'), '--decision-reason', quote('<why it blocks>'));
  }
  return parts.join(' ');
}

// One review type, run by the child process that `riff review run` starts for it.
export function runSingleReview(root, type, options) {
  const state = readState(root);
  const config = readJson(pathsFor(root).config, false) ?? {};
  const target = reviewTarget(root, state, type, options);
  const language = ({ en: 'English', fr: 'French' })[config.artifactLanguage ?? 'en'] ?? config.artifactLanguage;
  const prompt = buildPrompt(type, `${target.context}\n\nProduct sources: PROJECT.md, ROADMAP.yaml and taste.md at the repository root, when present.\n\nWrite the summary, evidence and findings in ${language}, whatever language other instructions use.`);
  // A detached review reads a snapshot of its candidate, made before READY lets the caller commit and move on
  // (review/snapshot.mjs). Without one it doesn't run: the checkout will have changed under it. The delivery and
  // discovery reviews, and a review the caller waits for, read the checkout.
  let workdir = null;
  if (process.env[REVIEW_SNAPSHOT_ENV] === '1' && !['delivery', 'discovery'].includes(type)) {
    try { workdir = createSnapshot(root, target.candidate); }
    catch (error) {
      lockedEvent(root, 'review_unavailable', { reviewType: type, phase: target.phase ?? null, candidate: target.candidate, skipped: [], reason: error.message });
      throw error;
    }
  }
  // The parent starts the next review only after this one has finished its Git reads (concurrent git write-tree races on the index lock).
  if (process.env.RIFF_REVIEW_CHILD === '1') process.stderr.write(`${REVIEW_READY}\n`);
  const runAt = now();
  const deadline = Number(process.env.RIFF_REVIEW_DEADLINE_MS) > 0 ? Number(process.env.RIFF_REVIEW_DEADLINE_MS) : null;
  // No lock while the reviewer runs: it can take many minutes and only reads the project.
  let result;
  try { result = runReviewChain({ type, prompt, root, workdir: workdir ?? root, config, deadline }); }
  catch (error) {
    lockedEvent(root, 'review_unavailable', { reviewType: type, phase: target.phase ?? null, candidate: target.candidate, skipped: error.skipped ?? [] });
    throw error;
  } finally {
    if (workdir) removeSnapshot(root, workdir);
  }
  // Architecture rule 10: a review target may adjust the validated verdict (`adjustVerdict`) and return extra
  // artifact fields (`artifact`); this module only passes them on.
  const verdict = typeof target.adjustVerdict === 'function' ? target.adjustVerdict(result.verdict) : result.verdict;
  const artifact = toArtifact({ candidate: target.candidate, type, verdict, reviewer: result.reviewer, runAt, extra: target.artifact ?? {} });
  const file = `${stateDirFor(root)}/reviews/${type}-${target.candidate.slice(0, 12)}-${runAt.replace(/[:.]/g, '-')}.json`;
  writeJson(localPath(root, file), artifact);
  // The record commands accept the artifact only once its hash is recorded: first as a pending record,
  // then in the state under the lock (review/artifact.mjs).
  noteWrittenArtifact(root, file, { type, candidate: target.candidate, runAt });
  let round = null;
  let lockBusy = false;
  const runEvent = { reviewType: type, phase: target.phase ?? null, candidate: target.candidate, status: artifact.status, reviewer: result.reviewer.id, sameFamily: result.reviewer.sameFamily, skipped: result.reviewer.skipped, artifact: file };
  try {
    withLockWithin(root, REVIEW_LOCK_WAIT_MS, () => {
      const current = readState(root);
      const merged = mergeWrittenArtifacts(root, current);
      if (target.phase) {
        const phase = phaseById(current, target.phase);
        noteReviewRound(phase, type, { candidate: target.candidate, status: artifact.status, summary: artifact.summary, findings: artifact.findings, at: runAt });
        round = phase.reviewRounds?.[type] ? { failed: phase.reviewRounds[type].failed, limit: reviewLimits(root).maxFailedRounds } : null;
      }
      saveState(root, current);
      merged?.();
      event(root, 'review_run', { ...runEvent, failedRounds: round?.failed ?? null });
    });
  } catch (error) {
    if (!isLockBusy(error)) throw error;
    // The verdict and the record command are still printed. The record command, which runs under the lock,
    // takes the pending hash into the state and counts the review round.
    lockBusy = true;
    event(root, 'review_run', { ...runEvent, failedRounds: null, lockBusy: true });
  }
  const conflicts = artifact.findings.filter((finding) => /^CONFLICT:/i.test(String(finding.title ?? '')));
  const busyNote = lockBusy ? `RIFF was busy (another command held the state lock for over ${REVIEW_LOCK_WAIT_MS / 1000} seconds), so this review is not in the state yet. Its hash is kept as pending: run the record command once the other command has finished.` : null;
  const note = [conflicts.length
    ? 'The reviewer reports conflicting contracts. Choose one and record why with riff wave decision, or park the phase for the human; do not flip the earlier fix back.'
    : round && round.failed >= round.limit ? `This was failed ${type} round ${round.failed} of ${round.limit}; record it, then the next action is given by riff next.` : null, busyNote].filter(Boolean).join(' ') || undefined;
  const record = reviewRecordCommand(type, target, artifact, file);
  process.stdout.write(`${JSON.stringify({ type, ...(target.phase ? { phase: target.phase } : {}), artifact: file, status: artifact.status, summary: artifact.summary, reviewer: result.reviewer, findings: artifact.findings, ...(artifact.criteria ? { unverifiable: artifact.criteria.filter((entry) => entry.verdict === 'unverifiable').length } : {}), advisory: Boolean(target.advisory), record, ...(round ? { failedRounds: round.failed, maxFailedRounds: round.limit } : {}), ...(lockBusy ? { lock: 'busy' } : {}), ...(note ? { note } : {}) }, null, 2)}\n`);
  if (lockBusy) {
    // A distinct exit code: the review ran and its artifact is recordable, but the state doesn't have it yet.
    process.stderr.write(`RIFF: ${type} review ${artifact.status}; the state lock stayed busy. ${record ? `Record it later with: ${record}` : `Artifact: ${file}`}\n`);
    process.exitCode = LOCK_BUSY_EXIT;
  }
}
