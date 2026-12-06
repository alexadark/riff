import { clip, now, optionRequired, run } from '../core/cli.mjs';
import { event } from '../core/events.mjs';
import { candidateTree } from '../core/git.mjs';
import { activePhase, activePhases, addDecision, dependenciesComplete, inActiveWave, saveState, selectPhase, setActiveWave } from '../core/state.mjs';
import { openDeferredFor, openedText, verifyLaterItems } from '../deferred.mjs';
import { phaseProof, proofVerdict, requiredReviewTypes, requireEnrolledCompletionGates, requireImprovementPass } from '../gates.mjs';
import { recordBackgroundReview } from '../review/background.mjs';
import { bestAttemptPlan, failedRounds, reviewLimits } from '../review/rounds.mjs';
import { readRunContract } from '../run-contract.mjs';
import { sweepAfterCompletion } from '../worktrees.mjs';
import { recordResidualRisk } from './risk.mjs';

// Takes a phase id; the wave command reads the state and resolves the phase first.
export const takesPhase = true;

export const usage = { wave: [
    "riff wave complete phase-1 --commit HEAD",
    "riff wave complete phase-1 --commit HEAD --accept-risks --reason \"owner decision\"   (owner instruction only)",
    "riff wave complete phase-1 --review FILE   (records the verdict of a background review)",
    "riff wave complete phase-1 --best-attempt   (at the review round limit, when the run contract keeps the best attempt)",
  ] };

export function completePhase(root, state, phase, commit) {
  const id = phase.id;
  activePhase(state, phase);
  verifyLaterItems(root, id);
  const commitTree = run('git', ['rev-parse', `${commit}^{tree}`], { cwd: root });
  if (run('git', ['rev-parse', commit], { cwd: root }) !== run('git', ['rev-parse', 'HEAD'], { cwd: root })) throw new Error('completion must refer to current HEAD');
  // A commit that differs from the validated and reviewed tree only in planning documents keeps that evidence.
  const { tree, files, types, failure, pending } = phaseProof(root, state, phase, commitTree);
  if (failure) throw new Error(failure.kind === 'validation' ? failure.reason : `a passing ${failure.kind} receipt with intact evidence for the exact ${failure.kind === 'security' ? 'sensitive ' : ''}commit tree is required`);
  requireEnrolledCompletionGates(root, state, phase);
  requireImprovementPass(state, phase);
  // The terminal checks of `riff finish --check` read the review types this completion required.
  phase.requiredReviews = types;
  if (files.length) phase.planningDifference = { tree, commit_tree: commitTree, files };
  else delete phase.planningDifference;
  // A review running in the background (review_mode background) doesn't hold the completion: the phase keeps it as
  // pending on the reviewed tree until `wave complete PHASE --review FILE` records its verdict.
  if (pending.length) phase.reviewPending = { types: pending, tree, at: now() };
  else delete phase.reviewPending;
  const bestAttempt = phase.acceptance?.source === 'best-attempt';
  if (bestAttempt) phase.acceptance.commit = run('git', ['rev-parse', commit], { cwd: root });
  const note = [files.length ? ` with the evidence of ${tree.slice(0, 12)} (only planning documents changed: ${files.join(', ')})` : '', bestAttempt ? ` as best attempt with ${phase.acceptance.risks.length} open finding(s)` : '', pending.length ? ` with its ${pending.join(' and ')} review pending in the background` : ''].join('');
  markCompleted(root, state, phase, commit, note);
}

export function markCompleted(root, state, phase, commit, note = '') {
  phase.commit = run('git', ['rev-parse', commit], { cwd: root });
  phase.status = 'completed';
  phase.reason = null;
  phase.blockerKind = null;
  state.lastCommit = phase.commit;
  setActiveWave(state, state.activeWave?.phase);
  state.humanAction = null;
  state.validationNeeds = [];
  saveState(root, state);
  event(root, 'phase_completed', { phase: phase.id, commit: phase.commit, ...(phase.acceptance ? { acceptedWithRisks: true } : {}), ...(phase.reviewPending ? { reviewPending: { types: phase.reviewPending.types, tree: phase.reviewPending.tree } } : {}) });
  // The deferred checks open once the completion is recorded, before the next phase is chosen.
  const opened = openDeferredFor(root, state, phase);
  const next = selectPhase(state);
  process.stdout.write(`${phase.id} completed${note} at ${phase.commit.slice(0, 12)}.\n${openedText(opened)}${next ? `Next ready: ${next.id}\n` : 'No further phase is ready.\n'}`);
}

export const findingKey = (text) => clip(text, 160).toLowerCase();

export function phaseResidualRisks(state, phase) {
  return state.securityFindings.filter((finding) => finding.kind === 'residual_risk' && finding.phase === phase.id);
}

// The owner may stop review rounds on a phase that hit the round limit and accept what is left as
// known residual risks. Validation stays mandatory; only the failing review types are waived, and
// only when every blocking finding of their last failed round is recorded as a residual risk.
export function acceptPhase(root, state, phase, commit, options) {
  const reason = String(optionRequired(options, 'reason')).trim();
  if (reason.length < 10) throw new Error('--reason must state the owner decision (at least 10 characters)');
  verifyLaterItems(root, phase.id);
  if (!['active', 'parked'].includes(phase.status)) throw new Error(`phase ${phase.id} must be active or parked at the review round limit to complete with accepted risks`);
  const others = activePhases(state).filter((item) => item.id !== phase.id);
  if (others.length && !(phase.status === 'active' && inActiveWave(state, phase.id))) throw new Error(`phase ${others[0].id} is active; finish or park it first`);
  if (!dependenciesComplete(state, phase)) throw new Error(`phase ${phase.id} has unfinished dependencies`);
  const commitTree = run('git', ['rev-parse', `${commit}^{tree}`], { cwd: root });
  if (run('git', ['rev-parse', commit], { cwd: root }) !== run('git', ['rev-parse', 'HEAD'], { cwd: root })) throw new Error('completion must refer to current HEAD');
  const validation = proofVerdict(root, state, { kind: 'validation', phase, tree: commitTree });
  if (!validation.valid) throw new Error(validation.reason);
  const limits = reviewLimits(root);
  const risks = phaseResidualRisks(state, phase);
  const recorded = new Set(risks.flatMap((risk) => [risk.finding, risk.summary].filter(Boolean).map(findingKey)));
  const waived = [];
  const types = requiredReviewTypes(root, phase, commitTree);
  for (const type of types) {
    if (proofVerdict(root, state, { kind: type, phase, tree: commitTree }).valid) continue;
    if (failedRounds(phase, type) < limits.maxFailedRounds) throw new Error(`${type} review has ${failedRounds(phase, type)} failed round(s) out of ${limits.maxFailedRounds}; owner completion applies only at the round limit. Otherwise record a passing ${type} review for the commit tree`);
    const last = (phase.reviewRounds?.[type]?.log ?? []).at(-1);
    const open = (last?.findings ?? []).filter((finding) => ['HIGH', 'CRITICAL'].includes(finding.severity) && !recorded.has(findingKey(finding.title)));
    if (open.length) {
      throw new Error(`record each remaining blocking ${type} finding of round ${last.round} as a residual risk first:\n${open.map((finding) => `  riff wave risk ${phase.id} --kind crash-window|runtime-unverified|edge-case --severity ${finding.severity} --summary ${JSON.stringify(finding.title)} --note "why the owner accepts it"`).join('\n')}`);
    }
    waived.push({ type, round: last?.round ?? null, failedRounds: failedRounds(phase, type) });
  }
  if (!waived.length) throw new Error('every required review passed for this commit tree; use riff wave complete without --accept-risks');
  requireEnrolledCompletionGates(root, state, phase);
  requireImprovementPass(state, phase);
  const at = now();
  addDecision(phase, { note: `Owner stopped review rounds and accepted the residual risks: ${reason}`, type: 'contract', source: 'owner', at });
  phase.requiredReviews = types;
  phase.acceptance = { source: 'owner', reason: clip(reason, 600), at, commit: run('git', ['rev-parse', commit], { cwd: root }), waived, risks: risks.map((risk) => ({ kind: risk.residual, severity: risk.severity, summary: clip(risk.summary, 200) })) };
  event(root, 'phase_accepted', { phase: phase.id, source: 'owner', reason: clip(reason, 200), waived: waived.map((entry) => entry.type), risks: risks.length });
  markCompleted(root, state, phase, commit, ` with ${risks.length} accepted residual risk(s) by owner decision`);
}

// Best attempt (P-018, DEC-004): at the review round limit, when the run contract keeps the best attempt, the
// pilot names `wave complete PHASE --best-attempt`. It restores the candidate with the fewest blocking findings
// (the latest on a tie) in the index and working tree of the phase's paths only, checks its validation, records
// each remaining blocking finding as a residual risk and the acceptance with its one question for the final
// report. The phase stays active: the staged candidate is then committed, the pre-commit gate lets it through
// (gates.mjs holds the accepted tree), and `wave complete --commit HEAD` completes it. A CRITICAL finding or a
// HIGH finding of a security review is refused (DEC-018): the phase is set aside instead.
export function acceptBestAttempt(root, state, phase) {
  activePhase(state, phase);
  // The contract accepts only best-attempt and park; a project without one parks as before.
  if ((readRunContract(root)?.on_review_limit ?? 'park') !== 'best-attempt') throw new Error(`the run contract sets on_review_limit to park, or the project has none: set the phase aside with riff wave park ${phase.id} --kind validation-failure`);
  const unstaged = run('git', ['diff', '--name-only', '-z'], { cwd: root }).split('\0').filter(Boolean);
  const { maxFailedRounds } = reviewLimits(root);
  const plan = bestAttemptPlan(root, state, phase, { staged: candidateTree(root), unstaged, maxFailedRounds });
  if (!plan) throw new Error(`no required review of ${phase.id} is at its round limit without a proof for the staged tree; best attempt applies only at the limit`);
  if (plan.problem) throw new Error(plan.problem.kind === 'refused' ? `best attempt refused for ${phase.id}: ${plan.problem.reason}. Set it aside: riff wave park ${phase.id} --kind validation-failure --reason "..."` : plan.problem.reason);
  const { best, types } = plan;
  // Only the phase's own files move; every other file of the index and working tree stays as it is.
  if (plan.restore.length) run('git', ['restore', `--source=${best.candidate}`, '--staged', '--worktree', '--', ...plan.restore], { cwd: root });
  if (candidateTree(root) !== best.candidate) throw new Error(`the staged tree differs from the best attempt ${best.candidate.slice(0, 12)} after the restore; check git status before going on`);
  phase.validation = plan.validation;
  const at = now();
  const recorded = new Set(phaseResidualRisks(state, phase).flatMap((risk) => [risk.finding, risk.summary].filter(Boolean).map(findingKey)));
  const rounds = best.rounds.map((entry) => `${entry.type} round ${entry.round}`).join(', ');
  for (const finding of best.findings) {
    if (recorded.has(findingKey(finding.title))) continue;
    recorded.add(findingKey(finding.title));
    recordResidualRisk(root, state, phase, { kind: 'edge-case', severity: finding.severity, summary: finding.title, finding: finding.title, note: `Accepted as best attempt (${rounds}) when the ${finding.type} review reached its round limit; the final report asks whether to keep it or add a correction phase.` });
  }
  const risks = phaseResidualRisks(state, phase);
  const question = `${phase.id} was accepted as best attempt with ${best.blocking} open blocking finding(s) after ${types.map((type) => `${failedRounds(phase, type)} failed ${type} rounds`).join(' and ')}: keep it as is, or add a correction phase for ${best.findings.length ? best.findings.map((finding) => `"${finding.title}"`).join(', ') : 'its findings'}?`;
  const reason = `Review round limit reached; the run contract keeps the best attempt (${rounds}, ${best.blocking} blocking finding(s)).`;
  addDecision(phase, { note: `RIFF kept the best attempt: ${reason}`, type: 'contract', source: 'run-contract', at });
  phase.acceptance = {
    source: 'best-attempt', reason, at, tree: best.candidate, commit: null, question,
    waived: types.map((type) => ({ type, round: best.rounds.find((entry) => entry.type === type)?.round ?? null, failedRounds: failedRounds(phase, type) })),
    risks: risks.map((risk) => ({ kind: risk.residual, severity: risk.severity, summary: clip(risk.summary, 200) })),
  };
  saveState(root, state);
  event(root, 'phase_accepted', { phase: phase.id, source: 'best-attempt', tree: best.candidate, waived: types, rounds: best.rounds, risks: risks.length, restored: plan.restore.length });
  process.stdout.write(`${phase.id} accepted as best attempt: ${plan.restore.length ? `restored the candidate of ${rounds} (${plan.restore.join(', ')})` : `kept the staged candidate of ${rounds}`}, ${best.blocking} blocking finding(s) recorded as residual risks.\nQuestion for the final report: ${question}\nCommit the staged candidate, then complete it: riff wave complete ${phase.id} --commit HEAD\n`);
}

// `riff wave complete PHASE --review FILE` records the verdict of a background review (review/background.mjs).
function recordPending(root, state, phase, file) {
  const { receipt, correction } = recordBackgroundReview(root, state, phase, file);
  const added = correction ? `Correction phase ${correction.id} appended to ROADMAP.yaml (${correction.done_when.length} done_when line(s))${correction.staged ? ' and staged' : ''}; riff next synchronizes it and has it committed.\n` : '';
  process.stdout.write(`${receipt.type} review ${receipt.status} recorded for ${phase.id} at ${receipt.candidate}, reviewed in the background.\n${added}`);
}

export function main({ root, state, options, id, phase }) {
  if (options.best_attempt === true) { acceptBestAttempt(root, state, phase); return; }
  if (typeof options.review === 'string') { recordPending(root, state, phase, options.review); return; }
  const commit = optionRequired(options, 'commit');
  if (phase.status === 'completed' && phase.commit === run('git', ['rev-parse', commit], { cwd: root })) { process.stdout.write(`${id} already completed.\n${openedText(openDeferredFor(root, state, phase))}`); return; }
  if (options.accept_risks === true) acceptPhase(root, state, phase, commit, options);
  else completePhase(root, state, phase, commit);
  sweepAfterCompletion(root);
}
