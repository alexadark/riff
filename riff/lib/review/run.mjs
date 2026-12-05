import { now } from '../core/cli.mjs';
import { event } from '../core/events.mjs';
import { candidateTree } from '../core/git.mjs';
import { withLockRetry } from '../core/lock.mjs';
import { pathsFor, readJson, stateDirFor, writeJson } from '../core/paths.mjs';
import { phaseById, readState, saveState } from '../core/state.mjs';
import { localPath } from '../safety.mjs';
import { toArtifact } from './artifact.mjs';
import { runReviewChain } from './chain.mjs';
import { SEVERITY_ORDER } from './output.mjs';
import { buildPrompt } from './prompt.mjs';
import { noteReviewRound, reviewLimits } from './rounds.mjs';
import { deliveryTarget } from './targets/delivery.mjs';
import { discoveryTarget } from './targets/discovery.mjs';
import { phaseTarget } from './targets/phase.mjs';
import { quickTarget } from './targets/quick.mjs';

export const REVIEW_READY = 'RIFF_REVIEW_TARGET_READY';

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

export function reviewRecordCommand(type, target, artifact, file) {
  if (target.advisory) return null;
  const quote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;
  if (type === 'discovery') return `riff discovery review --evidence ${file}`;
  if (type === 'delivery') return `riff finish --review ${file}`;
  const [via, rest] = artifact.reviewer.id.split(':');
  const parts = ['riff wave review', target.phase, '--type', type, '--status', artifact.status, '--summary', quote(artifact.summary), '--evidence', file, '--model', quote(`${via}:${rest.split('@')[0]}`), '--reasoning', rest.split('@')[1]];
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
  // The parent starts the next review only after this one has finished its Git reads (concurrent git write-tree races on the index lock).
  if (process.env.RIFF_REVIEW_CHILD === '1') process.stderr.write(`${REVIEW_READY}\n`);
  const runAt = now();
  const deadline = Number(process.env.RIFF_REVIEW_DEADLINE_MS) > 0 ? Number(process.env.RIFF_REVIEW_DEADLINE_MS) : null;
  // No lock while the reviewer runs: it can take many minutes and only reads the project.
  let result;
  try { result = runReviewChain({ type, prompt, root, config, deadline }); }
  catch (error) {
    withLockRetry(root, () => event(root, 'review_unavailable', { reviewType: type, phase: target.phase ?? null, candidate: target.candidate, skipped: error.skipped ?? [] }));
    throw error;
  }
  // Architecture rule 10: a review target may adjust the validated verdict (`adjustVerdict`) and return extra
  // artifact fields (`artifact`); this module only passes them on.
  const verdict = typeof target.adjustVerdict === 'function' ? target.adjustVerdict(result.verdict) : result.verdict;
  const artifact = toArtifact({ candidate: target.candidate, type, verdict, reviewer: result.reviewer, runAt, extra: target.artifact ?? {} });
  const file = `${stateDirFor(root)}/reviews/${type}-${target.candidate.slice(0, 12)}-${runAt.replace(/[:.]/g, '-')}.json`;
  writeJson(localPath(root, file), artifact);
  let round = null;
  withLockRetry(root, () => {
    if (target.phase) {
      const current = readState(root);
      const phase = phaseById(current, target.phase);
      if (noteReviewRound(phase, type, { candidate: target.candidate, status: artifact.status, summary: artifact.summary, findings: artifact.findings, at: runAt })) saveState(root, current);
      round = phase.reviewRounds?.[type] ? { failed: phase.reviewRounds[type].failed, limit: reviewLimits(root).maxFailedRounds } : null;
    }
    event(root, 'review_run', { reviewType: type, phase: target.phase ?? null, candidate: target.candidate, status: artifact.status, reviewer: result.reviewer.id, sameFamily: result.reviewer.sameFamily, skipped: result.reviewer.skipped, artifact: file, failedRounds: round?.failed ?? null });
  });
  const conflicts = artifact.findings.filter((finding) => /^CONFLICT:/i.test(String(finding.title ?? '')));
  const note = conflicts.length
    ? 'The reviewer reports conflicting contracts. Choose one and record why with riff wave decision, or park the phase for the human; do not flip the earlier fix back.'
    : round && round.failed >= round.limit ? `This was failed ${type} round ${round.failed} of ${round.limit}; record it, then park the phase for the human (riff review run explains how).` : undefined;
  process.stdout.write(`${JSON.stringify({ type, ...(target.phase ? { phase: target.phase } : {}), artifact: file, status: artifact.status, summary: artifact.summary, reviewer: result.reviewer, findings: artifact.findings, ...(artifact.criteria ? { unverifiable: artifact.criteria.filter((entry) => entry.verdict === 'unverifiable').length } : {}), advisory: Boolean(target.advisory), record: reviewRecordCommand(type, target, artifact, file), ...(round ? { failedRounds: round.failed, maxFailedRounds: round.limit } : {}), ...(note ? { note } : {}) }, null, 2)}\n`);
}
