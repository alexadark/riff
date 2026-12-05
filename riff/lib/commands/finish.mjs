import { fail, now, parseOptions, run } from '../core/cli.mjs';
import { storeEvidence } from '../core/evidence.mjs';
import { event } from '../core/events.mjs';
import { candidateTree, gitRoot } from '../core/git.mjs';
import { withLock } from '../core/lock.mjs';
import { readJson } from '../core/paths.mjs';
import { readState, saveState } from '../core/state.mjs';
import { observationList } from '../dashboard.mjs';
import { finishCheckText } from '../deferred.mjs';
import { checkTerminalPhaseEvidence, discoveryEnrolled, discoveryGate, pendingObservationError, proofVerdict, reviewArtifact } from '../gates.mjs';
import { closeOpenRun } from '../run.mjs';
import { localPath } from '../safety.mjs';

export const usage = { lifecycle: [
    "riff finish --review FILE",
    "riff finish --check",
  ] };

function acceptedPhasesText(state) {
  const accepted = state.phases.filter((phase) => phase.status === 'completed' && phase.acceptance);
  if (!accepted.length) return '';
  return `Phases accepted by the owner with residual risks (${accepted.length}; review rounds stopped at the limit, validation passed):\n${accepted.map((phase) => `- ${phase.id} ${phase.title ?? ''}: waived ${phase.acceptance.waived.map((entry) => `${entry.type} after ${entry.failedRounds} failed rounds`).join(', ')}. Owner decision: ${phase.acceptance.reason}\n${phase.acceptance.risks.map((risk) => `  - ${risk.severity} ${risk.kind}: ${risk.summary}`).join('\n')}`).join('\n')}\n`;
}

function cmdFinish(tokens) {
  const options = parseOptions(tokens);
  const root = gitRoot();
  const state = readState(root);
  if (discoveryEnrolled(root, state)) {
    const observationError = pendingObservationError(state);
    if (observationError) throw new Error(observationError);
  }
  if (options.review) {
    checkTerminalPhaseEvidence(root, state);
    if (discoveryEnrolled(root, state)) discoveryGate(root, state);
    const candidate = candidateTree(root);
    if (state.deliveryReview?.status === 'fail' && state.deliveryReview.candidate === candidate) {
      throw new Error('repeated final delivery review after a failure on the unchanged candidate; revise the delivery or add a correction phase');
    }
    const headTree = run('git', ['rev-parse', 'HEAD^{tree}'], { cwd: root });
    if (candidate !== headTree) throw new Error('final delivery review must bind the current HEAD candidate tree');
    if (run('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: root })) throw new Error('final delivery review requires a clean tracked candidate');
    const deliveryStatus = readJson(localPath(root, options.review)).status;
    if (!['pass', 'fail'].includes(deliveryStatus)) throw new Error('delivery review status must be pass or fail');
    const proof = reviewArtifact(root, options.review, candidate, 'delivery', deliveryStatus, state);
    state.deliveryReview = {
      version: 1,
      type: 'delivery',
      status: deliveryStatus,
      candidate,
      reviewer: proof.artifact.reviewer,
      evidence: storeEvidence(root, 'delivery', proof.bytes),
      reviewedAt: now(),
    };
    saveState(root, state);
    event(root, 'delivery_review', { candidate, evidence: state.deliveryReview.evidence });
    process.stdout.write(`Final delivery review ${deliveryStatus} recorded at ${candidate}.\n`);
    return;
  }
  if (!options.check) throw new Error('finish requires --check or --review FILE; Git publication remains an explicit separate action');
  checkTerminalPhaseEvidence(root, state);
  if (discoveryEnrolled(root, state)) {
    discoveryGate(root, state);
    const candidate = run('git', ['rev-parse', 'HEAD^{tree}'], { cwd: root });
    if (!proofVerdict(root, state, { kind: 'delivery', tree: candidate }).valid) throw new Error('enrolled project requires an intact passing final delivery review for the current candidate');
  }
  if (run('git', ['status', '--porcelain'], { cwd: root })) throw new Error('commit or preserve pending project changes before finishing');
  // Refused while a deferred entry is open or failed; otherwise the end-of-run list, empty for most projects.
  const endOfRun = finishCheckText(root, state);
  // Expert-review findings never block delivery: they ship with the agent's documented interim decision and stay listed.
  const expert = observationList(state).filter((finding) => finding.status === 'expert_review');
  const expertText = expert.length ? `Points for a human expert when one is available (${expert.length}: security findings and known residual risks), shipped with the interim decision in each note:\n${expert.map((finding) => `- ${finding.severity} ${finding.summary}: ${finding.review.note}`).join('\n')}\n` : '';
  const closed = closeOpenRun(root);
  process.stdout.write(`Ready for explicit Git finalization at ${run('git', ['rev-parse', 'HEAD'], { cwd: root })}.\n${acceptedPhasesText(state)}${expertText}${endOfRun}No push, merge or deployment performed.\n${closed ? `Closed run ${closed.id}.\n` : ''}`);
}

// Recording a delivery review writes state under the lock; the check only reads.
export function main(tokens) {
  try {
    if (!parseOptions(tokens).review) cmdFinish(tokens);
    else withLock(gitRoot(), () => cmdFinish(tokens));
  } catch (error) { fail(error.message); }
}
