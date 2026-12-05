import path from 'node:path';
import { now, optionRequired } from '../core/cli.mjs';
import { receiptFor, storeEvidence } from '../core/evidence.mjs';
import { event } from '../core/events.mjs';
import { candidateTree } from '../core/git.mjs';
import { pathsFor, writeJson } from '../core/paths.mjs';
import { activePhase, saveState } from '../core/state.mjs';
import { discoveryEnrolled, requireValidation, reviewArtifact } from '../gates.mjs';
import { parseSeverity } from '../review/output.mjs';
import { noteReviewRound } from '../review/rounds.mjs';
import { localPath } from '../safety.mjs';

// Takes a phase id; the wave command reads the state and resolves the phase first.
export const takesPhase = true;

export const usage = { wave: [
    "riff wave review phase-1 --type functional --status pass --summary \"Vertical outcome works\" --evidence .riff-data/review.json",
  ] };

export function recordReview(root, state, phase, options) {
  const type = optionRequired(options, 'type');
  if (!['functional', 'security'].includes(type)) throw new Error('--type must be functional or security');
  const status = optionRequired(options, 'status');
  if (!['pass', 'fail'].includes(status)) throw new Error('--status must be pass or fail');
  const severity = type === 'security' ? parseSeverity(options.severity) : null;
  const candidate = candidateTree(root);
  if (options.candidate && options.candidate !== candidate) throw new Error('review candidate differs from the current staged tree');
  const previous = receiptFor(root, phase, type);
  if (discoveryEnrolled(root, state) && previous?.status === 'fail' && previous.candidate === candidate) {
    throw new Error(`repeated ${type} review after a failure on the unchanged candidate; record one targeted correction before retrying`);
  }
  if (status === 'pass') requireValidation(root, phase, candidate);
  // Accepts only an artifact `riff review run` wrote, unchanged; its hash is saved with the receipt below.
  const proof = reviewArtifact(root, optionRequired(options, 'evidence'), candidate, type, status, state);
  const receipt = {
    version: 1,
    phase: phase.id,
    type,
    status,
    severity,
    candidate,
    evidence: storeEvidence(root, `${phase.id}-${type}`, proof.bytes),
    reviewer: proof.artifact.reviewer,
    summary: optionRequired(options, 'summary'),
    what_could_happen: options.what_could_happen ?? null,
    affected: options.affected ?? null,
    recommended_fix: options.recommended_fix ?? null,
    decision_reason: options.decision_reason ?? null,
    reviewedAt: now(),
    model: options.model ?? null,
    reasoning: options.reasoning ?? null,
  };
  if (type === 'security' && status === 'fail') {
    for (const field of ['what_could_happen', 'affected', 'recommended_fix', 'decision_reason']) {
      if (!receipt[field]) throw new Error(`security failures require --${field.replaceAll('_', '-')}`);
    }
  }
  writeJson(localPath(root, path.join(pathsFor(root).receipts, `${phase.id}-${type}.json`)), receipt);
  noteReviewRound(phase, type, { candidate, status, summary: proof.artifact.summary ?? receipt.summary, findings: proof.artifact.findings, at: proof.artifact.runAt ?? receipt.reviewedAt });
  state.reviews[type] = receipt;
  if (options.model) state.model = { name: options.model, reasoning: options.reasoning ?? null, fast_available: options.fast_available === 'true' };
  // A failed security review never parks the phase: the agent corrects and reviews a new candidate.
  // The finding stays an observation until it is resolved or deferred to a security expert.
  if (type === 'security' && status === 'fail') state.securityFindings.push(receipt);
  saveState(root, state);
  event(root, `${type}_review`, { phase: phase.id, status, severity, candidate: receipt.candidate, summary: receipt.summary });
  return receipt;
}

export function main({ root, state, options, id, phase }) {
  activePhase(state, phase);
  const receipt = recordReview(root, state, phase, options);
  process.stdout.write(`${receipt.type} review ${receipt.status} recorded for ${id} at ${receipt.candidate}.\n`);
}
