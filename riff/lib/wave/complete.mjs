import { clip, now, optionRequired, run } from '../core/cli.mjs';
import { evidenceValid, receiptFor } from '../core/evidence.mjs';
import { event } from '../core/events.mjs';
import { activePhase, activePhases, addDecision, dependenciesComplete, inActiveWave, saveState, selectPhase, setActiveWave } from '../core/state.mjs';
import { openDeferredFor, openedText, verifyLaterItems } from '../deferred.mjs';
import { evidenceTreeFor, requireEnrolledCompletionGates, requireImprovementPass, requireValidation, reviewTypesFor } from '../gates.mjs';
import { failedRounds, reviewLimits } from '../review/rounds.mjs';
import { sweepAfterCompletion } from '../worktrees.mjs';

// Takes a phase id; the wave command reads the state and resolves the phase first.
export const takesPhase = true;

export const usage = { wave: [
    "riff wave complete phase-1 --commit HEAD",
    "riff wave complete phase-1 --commit HEAD --accept-risks --reason \"owner decision\"   (owner instruction only)",
  ] };

export function completePhase(root, state, phase, commit) {
  const id = phase.id;
  activePhase(state, phase);
  verifyLaterItems(root, id);
  const commitTree = run('git', ['rev-parse', `${commit}^{tree}`], { cwd: root });
  if (run('git', ['rev-parse', commit], { cwd: root }) !== run('git', ['rev-parse', 'HEAD'], { cwd: root })) throw new Error('completion must refer to current HEAD');
  // A commit that differs from the validated and reviewed tree only in planning documents keeps that evidence.
  const { tree, files } = evidenceTreeFor(root, state, phase, commitTree);
  requireValidation(root, phase, tree);
  const functional = receiptFor(root, phase, 'functional');
  const security = receiptFor(root, phase, 'security');
  if (!functional || functional.status !== 'pass' || functional.candidate !== tree || !evidenceValid(root, functional.evidence)) throw new Error('a passing functional receipt with intact evidence for the exact commit tree is required');
  if (phase.sensitive && (!security || security.status !== 'pass' || security.candidate !== tree || !evidenceValid(root, security.evidence))) throw new Error('a passing security receipt with intact evidence for the exact sensitive commit tree is required');
  requireEnrolledCompletionGates(root, state, phase);
  requireImprovementPass(state, phase);
  if (files.length) phase.planningDifference = { tree, commit_tree: commitTree, files };
  else delete phase.planningDifference;
  markCompleted(root, state, phase, commit, files.length ? ` with the evidence of ${tree.slice(0, 12)} (only planning documents changed: ${files.join(', ')})` : '');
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
  event(root, 'phase_completed', { phase: phase.id, commit: phase.commit, ...(phase.acceptance ? { acceptedWithRisks: true } : {}) });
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
  requireValidation(root, phase, commitTree);
  const limits = reviewLimits(root);
  const risks = phaseResidualRisks(state, phase);
  const recorded = new Set(risks.flatMap((risk) => [risk.finding, risk.summary].filter(Boolean).map(findingKey)));
  const waived = [];
  for (const type of reviewTypesFor(phase)) {
    const receipt = receiptFor(root, phase, type);
    if (receipt?.status === 'pass' && receipt.candidate === commitTree && evidenceValid(root, receipt.evidence)) continue;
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
  phase.acceptance = { source: 'owner', reason: clip(reason, 600), at, commit: run('git', ['rev-parse', commit], { cwd: root }), waived, risks: risks.map((risk) => ({ kind: risk.residual, severity: risk.severity, summary: clip(risk.summary, 200) })) };
  event(root, 'phase_accepted', { phase: phase.id, source: 'owner', reason: clip(reason, 200), waived: waived.map((entry) => entry.type), risks: risks.length });
  markCompleted(root, state, phase, commit, ` with ${risks.length} accepted residual risk(s) by owner decision`);
}

export function main({ root, state, options, id, phase }) {
  const commit = optionRequired(options, 'commit');
  if (phase.status === 'completed' && phase.commit === run('git', ['rev-parse', commit], { cwd: root })) { process.stdout.write(`${id} already completed.\n${openedText(openDeferredFor(root, state, phase))}`); return; }
  if (options.accept_risks === true) acceptPhase(root, state, phase, commit, options);
  else completePhase(root, state, phase, commit);
  sweepAfterCompletion(root);
}
