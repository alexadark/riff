import { fail, now, optionRequired, parseOptions, run } from '../core/cli.mjs';
import { storeEvidence } from '../core/evidence.mjs';
import { event } from '../core/events.mjs';
import { gitRoot } from '../core/git.mjs';
import { withLock } from '../core/lock.mjs';
import { readJson } from '../core/paths.mjs';
import { readState, saveState } from '../core/state.mjs';
import { DISCOVERY_MANIFEST, discoverySnapshot } from '../delivery-contract.mjs';
import { proofVerdict, reviewArtifact } from '../gates.mjs';
import { localPath } from '../safety.mjs';

export const usage = [
  "riff discovery [snapshot|check|review --evidence FILE]",
];

function cmdDiscovery(tokens) {
  const root = gitRoot();
  const action = tokens[0] ?? 'check';
  const options = parseOptions(tokens.slice(1));
  const state = readState(root);
  if (!['snapshot', 'check', 'review'].includes(action)) throw new Error('use discovery snapshot, discovery check, or discovery review --evidence FILE');
  if (action === 'snapshot') {
    const snapshot = discoverySnapshot(root);
    const prior = state.discovery;
    const same = prior?.digest === snapshot.digest;
    state.discovery = {
      ...snapshot,
      snapshotAt: same ? prior.snapshotAt : now(),
      review: same ? prior.review ?? null : null,
      ...(same && prior.lastReviewAttempt ? { lastReviewAttempt: prior.lastReviewAttempt } : {}),
      // A snapshot that only adds RIFF's generated correction phases keeps the review of the dossier before them.
      ...(same && prior.generated ? { generated: prior.generated } : {}),
      ...(prior?.failedRounds ? { failedRounds: prior.failedRounds } : {}),
      ...(prior?.lastPassCommit ? { lastPassCommit: prior.lastPassCommit, lastPassAt: prior.lastPassAt } : {}),
    };
    saveState(root, state);
    event(root, 'discovery_snapshot', snapshot);
    process.stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`);
    return;
  }
  const snapshot = discoverySnapshot(root);
  if (!state.discovery || state.discovery.manifest !== DISCOVERY_MANIFEST) throw new Error('discovery snapshot is required before checking or reviewing the dossier');
  if (state.discovery.digest !== snapshot.digest) throw new Error('discovery snapshot is stale; run discovery snapshot before checking or reviewing');
  if (action === 'check') {
    if (!proofVerdict(root, state, { kind: 'discovery', tree: snapshot.digest }).valid) throw new Error('discovery dossier lacks an intact passing independent review');
    process.stdout.write(`${JSON.stringify({ ...snapshot, reviewed: true }, null, 2)}\n`);
    return;
  }
  const evidence = optionRequired(options, 'evidence');
  const supplied = readJson(localPath(root, evidence));
  const status = supplied?.status;
  if (!['pass', 'fail'].includes(status)) throw new Error('discovery review status must be pass or fail');
  if (state.discovery.review?.status === 'fail' && state.discovery.review.candidate === snapshot.digest) {
    throw new Error('repeated discovery review after a failure on the unchanged candidate; revise the dossier before retrying');
  }
  const proof = reviewArtifact(root, evidence, snapshot.digest, 'discovery', status, state);
  state.discovery.review = {
    version: 1,
    type: 'discovery',
    status,
    candidate: snapshot.digest,
    reviewer: proof.artifact.reviewer,
    evidence: storeEvidence(root, 'discovery', proof.bytes),
    reviewedAt: now(),
  };
  // Failed rounds accumulate across revised snapshots until a review passes; the review bridge caps them.
  state.discovery.failedRounds = status === 'pass' ? 0 : (state.discovery.failedRounds ?? 0) + 1;
  // The next evolution is reviewed as a diff from the dossier accepted here.
  if (status === 'pass') {
    // This review judged the snapshot itself: the alias to an earlier reviewed snapshot isn't needed anymore.
    delete state.discovery.generated;
    // A dossier reviewed before the first commit has no commit to diff from yet.
    try { state.discovery.lastPassCommit = run('git', ['rev-parse', 'HEAD'], { cwd: root }); } catch { delete state.discovery.lastPassCommit; }
    state.discovery.lastPassAt = state.discovery.review.reviewedAt;
  }
  saveState(root, state);
  event(root, 'discovery_review', { candidate: snapshot.digest, status, evidence: state.discovery.review.evidence });
  process.stdout.write(`Discovery review ${status} recorded at ${snapshot.digest}.\n`);
}

export function main(tokens) {
  try { withLock(gitRoot(), () => cmdDiscovery(tokens)); } catch (error) { fail(error.message); }
}
