import { writeFileSync } from 'node:fs';
import { clip, fail, now, parseOptions, run } from '../core/cli.mjs';
import { missingFactLines } from '../briefs.mjs';
import { storeEvidence } from '../core/evidence.mjs';
import { event } from '../core/events.mjs';
import { candidateTree, gitRoot, untrackedFiles } from '../core/git.mjs';
import { withLock } from '../core/lock.mjs';
import { ensureDir, readJson, stateDirFor } from '../core/paths.mjs';
import { readState, saveState } from '../core/state.mjs';
import { observationList } from '../dashboard.mjs';
import { deferredEntries, finishCheckText, listLine } from '../deferred.mjs';
import { checkTerminalPhaseEvidence, discoveryEnrolled, discoveryGate, pendingObservationError, proofVerdict, reviewArtifact } from '../gates.mjs';
import { formatSeconds, projectMetrics, STOP_CAUSES } from '../metrics.mjs';
import { setAsidePhases } from '../phase-selection.mjs';
import { waitForBackgroundReviews } from '../review/background.mjs';
import { readRunContract } from '../run-contract.mjs';
import { closeOpenRun, currentRun } from '../run.mjs';
import { localPath } from '../safety.mjs';

export const usage = { lifecycle: [
    "riff finish --review FILE",
    "riff finish --check",
    "riff finish --wait-reviews   (waits for the background reviews of the run)",
  ] };

function acceptedPhasesText(state) {
  const accepted = state.phases.filter((phase) => phase.status === 'completed' && phase.acceptance?.source === 'owner');
  if (!accepted.length) return '';
  return `Phases accepted by the owner with residual risks (${accepted.length}; review rounds stopped at the limit, validation passed):\n${accepted.map((phase) => `- ${phase.id} ${phase.title ?? ''}: waived ${phase.acceptance.waived.map((entry) => `${entry.type} after ${entry.failedRounds} failed rounds`).join(', ')}. Owner decision: ${phase.acceptance.reason}\n${phase.acceptance.risks.map((risk) => `  - ${risk.severity} ${risk.kind}: ${risk.summary}`).join('\n')}`).join('\n')}\n`;
}

// What a phase set aside for the run needs before it can go on, by the kind its stop recorded.
const NEEDED = {
  'credentials-or-access': 'an access or credential from the owner',
  'third-party-verification': 'an answer or a check from a third party',
  'destructive-target': 'the owner to name the target of a destructive operation',
  'validation-failure': 'an owner decision on the failed validation or review',
};

// Where the stop of a set-aside phase kept its work (wave/park.mjs), and how it comes back.
function keptText({ id, keptWork }) {
  if (!keptWork?.ref) return '';
  return keptWork.restored ? `. Its work is kept at ${keptWork.ref}, restored in the checkout` : `. Its work is kept at ${keptWork.ref} (riff wave restore ${id})`;
}

function phaseLine(phase, aside, byId) {
  const title = `${phase.id}${phase.title ? ` ${phase.title}` : ''}`;
  if (phase.status === 'completed') {
    // A review that failed in the background names the correction phase whose completion covers it.
    const at = `${phase.commit ? ` at ${phase.commit.slice(0, 12)}` : ''}${phase.correction ? `; its ${phase.correction.type} review failed in the background, corrected by ${phase.correction.id}` : ''}`;
    if (phase.acceptance?.source === 'best-attempt') return `- ${title}: accepted as best attempt${at}, ${phase.acceptance.risks.length} open finding(s) kept as residual risks. Question: ${phase.acceptance.question}`;
    if (phase.acceptance) return `- ${title}: completed${at}, accepted by the owner with ${phase.acceptance.risks.length} residual risk(s): ${clip(phase.acceptance.reason, 200)}`;
    return `- ${title}: completed${at}`;
  }
  const cause = aside.get(phase.id);
  if (cause === phase.id) return `- ${title}: set aside, ${phase.status} (${phase.blockerKind}). Needed: ${NEEDED[phase.blockerKind] ?? 'an owner decision'}: ${clip(phase.reason ?? 'no reason recorded', 240)}${keptText(phase)}`;
  if (cause) return `- ${title}: set aside, depends on ${cause} (${byId.get(cause).status}, ${byId.get(cause).blockerKind}). Needed: ${cause} first`;
  return `- ${title}: ${phase.status}`;
}

// The figures of `riff metrics` for the run, read before the run closes.
function figureLines(root, runId) {
  const figures = projectMetrics(root).runs.find((entry) => entry.id === runId);
  if (!figures) return ['- No run events: the figures of riff metrics are unknown for this report.'];
  const stops = figures.stops ? Object.values(figures.stops).reduce((sum, value) => sum + value, 0) : null;
  const causes = figures.stops ? STOP_CAUSES.filter((cause) => figures.stops[cause]).map((cause) => `${cause.replaceAll('_', ' ')} ${figures.stops[cause]}`) : [];
  const reviews = figures.reviews?.reduce((sum, entry) => ({ count: sum.count + entry.count, failed: sum.failed + entry.failed }), { count: 0, failed: 0 });
  const known = (value) => (value === null || value === undefined ? 'unknown' : String(value));
  return [
    `- Stops that needed a human: ${known(stops)}${causes.length ? ` (${causes.join(', ')})` : ''}`,
    `- Waiting time after stops: ${formatSeconds(figures.waiting_seconds)}`,
    ...(figures.review_waiting_seconds === undefined ? [] : [`- Waiting on reviews: ${figures.review_waiting_seconds ? `blocking ${formatSeconds(figures.review_waiting_seconds.blocking)}, background ${formatSeconds(figures.review_waiting_seconds.background)}` : 'unknown'}`]),
    `- Reviews: ${reviews ? `${reviews.count}, ${reviews.failed} failed` : 'unknown'}; repeated after a pass: ${known(figures.reviews_repeated_after_pass)}`,
    `- Phases completed: ${known(figures.phases_completed)}, without a failed validation or review: ${known(figures.phases_first_time)}`,
  ];
}

// The single final report (P-018): one line per phase (completed, accepted as best attempt with its question,
// set aside with the cause and what is needed), the deferred queue, the human gestures of the run contract and
// the figures of the run. Written by a passing `riff finish --check`, before the run closes, as one file under
// the state folder; the `final_report` event marks the run as reported for `riff metrics`.
function writeFinalReport(root, state, head) {
  const run = currentRun(state);
  const aside = setAsidePhases(state.phases);
  const byId = new Map(state.phases.map((phase) => [phase.id, phase]));
  let gestures = [];
  try { gestures = readRunContract(root)?.human_gestures ?? []; } catch { /* finishCheckText already reports an invalid contract */ }
  const deferred = deferredEntries(state);
  const completed = state.phases.filter((phase) => phase.status === 'completed');
  const accepted = completed.filter((phase) => phase.acceptance?.source === 'best-attempt');
  const lines = [
    `# Final report${run ? `, run ${run.id}` : ''}`,
    '',
    `HEAD ${head}. No push, merge or deployment performed.`,
    '',
    `## Phases (${completed.length} completed, ${accepted.length} accepted as best attempt, ${aside.size} set aside)`,
    ...state.phases.map((phase) => phaseLine(phase, aside, byId)),
    '',
    '## Deferred queue',
    ...(deferred.length ? deferred.map((entry) => `- ${listLine(entry)}`) : ['- none']),
    '',
    '## Human gestures',
    ...(gestures.length ? gestures.map((gesture) => `- ${gesture.id ? `${gesture.id} ` : ''}(${gesture.when}${gesture.phases.includes('*') ? '' : `, ${gesture.phases.join(', ')}`}): ${gesture.what}`) : ['- none']),
    '',
    '## Missing facts',
    ...missingFactLines(state),
    '',
    '## Figures of the run (riff metrics)',
    ...figureLines(root, run?.id ?? null),
    '',
  ];
  const relative = `${stateDirFor(root)}/final-reports/${run?.id ?? 'outside-run'}.md`;
  const file = localPath(root, relative);
  ensureDir(file, true);
  writeFileSync(file, lines.join('\n'));
  event(root, 'final_report', { run: run?.id ?? null, file: relative, completed: completed.length, accepted: accepted.map((phase) => phase.id), set_aside: [...aside.keys()] });
  return relative;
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
  // The pilot reads the same two conditions before it proposes the final report (pilot/facts.mjs, endFacts).
  if (run('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: root })) throw new Error('commit or preserve pending project changes before finishing');
  const untracked = untrackedFiles(root);
  if (untracked.length) throw new Error(`commit, remove or ignore the untracked files before finishing: ${untracked.slice(0, 10).join(', ')}${untracked.length > 10 ? ', ...' : ''}`);
  // Refused while a deferred entry is open or failed; otherwise the end-of-run list, empty for most projects.
  const endOfRun = finishCheckText(root, state);
  // Expert-review findings never block delivery: they ship with the agent's documented interim decision and stay listed.
  const expert = observationList(state).filter((finding) => finding.status === 'expert_review');
  const expertText = expert.length ? `Points for a human expert when one is available (${expert.length}: security findings and known residual risks), shipped with the interim decision in each note:\n${expert.map((finding) => `- ${finding.severity} ${finding.summary}: ${finding.review.note}`).join('\n')}\n` : '';
  const head = run('git', ['rev-parse', 'HEAD'], { cwd: root });
  const report = writeFinalReport(root, state, head);
  const closed = closeOpenRun(root);
  process.stdout.write(`Ready for explicit Git finalization at ${head}.\n${acceptedPhasesText(state)}${expertText}${endOfRun}No push, merge or deployment performed.\nFinal report: ${report}\n${closed ? `Closed run ${closed.id}.\n` : ''}`);
}

// Recording a delivery review writes state under the lock. The check reads, then on success writes the final report
// and its event, and closes the run under the lock.
// `riff finish --wait-reviews` (review/background.mjs) waits for the background reviews of the run without the lock.
export function main(tokens) {
  try {
    if (parseOptions(tokens).wait_reviews === true) waitForBackgroundReviews(gitRoot());
    else if (!parseOptions(tokens).review) cmdFinish(tokens);
    else withLock(gitRoot(), () => cmdFinish(tokens));
  } catch (error) { fail(error.message); }
}
