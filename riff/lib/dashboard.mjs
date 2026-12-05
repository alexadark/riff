import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { riffVersion, run } from './core/cli.mjs';
import { recentEvents } from './core/events.mjs';
import { candidateTree } from './core/git.mjs';
import { dependenciesComplete, phaseById, PHASE_STATES, readState } from './core/state.mjs';
import { selectReadyPhase } from './phase-selection.mjs';

// A silent or non-HTTP listener still owns its port. Never stop it by a saved PID.
export async function portAvailable(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen({ port, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

export function groupFindings(findings = []) {
  const groups = new Map();
  const ranks = ['INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
  for (const finding of findings) {
    const key = JSON.stringify([finding.kind, finding.summary, finding.affected, finding.phase]);
    const previous = groups.get(key);
    const severity = previous && ranks.indexOf(previous.severity) > ranks.indexOf(finding.severity) ? previous.severity : finding.severity;
    groups.delete(key);
    groups.set(key, { ...finding, severity, occurrences: (previous?.occurrences ?? 0) + 1,
      firstSeen: previous?.firstSeen ?? finding.reviewedAt, lastSeen: finding.reviewedAt });
  }
  return [...groups.values()].map((finding) => ({ ...finding,
    category: ['orphan_file', 'todo_without_reference'].includes(finding.kind) && ['INFO', 'LOW'].includes(finding.severity) ? 'code' : 'security',
  }));
}

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function observationList(state) {
  return groupFindings(state.securityFindings ?? []).reverse().map((finding) => {
    const id = digest([finding.kind, finding.summary, finding.affected, finding.phase]);
    const revision = digest([finding.occurrences, finding.lastSeen, finding.severity]);
    const review = state.observationReviews?.[id] ?? null;
    return { ...finding, id, revision, review,
      status: review?.revision === revision ? review.status : 'pending',
      reopened: Boolean(review && review.revision !== revision),
    };
  });
}

export function reviewObservation(state, { id, revision, status, note }) {
  if (!['pending', 'resolved', 'false_positive', 'expert_review'].includes(status)) throw new Error('Invalid observation status');
  if (typeof note !== 'string' || note.trim().length < 3 || note.length > 2000) throw new Error('A reason between 3 and 2000 characters is required');
  const finding = observationList(state).find((entry) => entry.id === id);
  if (!finding) throw new Error('Observation not found');
  if (finding.revision !== revision) throw new Error('Observation changed; reload before reviewing it');
  const review = { id, revision, status, note: note.trim(), at: new Date().toISOString() };
  state.observationReviews ??= {};
  state.observationReviews[id] = review;
  state.observationHistory ??= [];
  state.observationHistory.push(review);
  return review;
}

function receiptValidity(root, phase, receipt) {
  if (!receipt) return null;
  try {
    const expected = phase?.status === 'completed' && phase.commit
      ? run('git', ['rev-parse', `${phase.commit}^{tree}`], { cwd: root })
      : candidateTree(root);
    return receipt.candidate === expected;
  } catch { return false; }
}

export function dashboardData(root) {
  const state = readState(root);
  let gitCommit = null;
  try { gitCommit = run('git', ['log', '-1', '--format=%H %s'], { cwd: root }); } catch { /* no commits */ }
  const ready = state.phases.filter((phase) => phase.status === 'ready' && dependenciesComplete(state, phase));
  const phases = Object.fromEntries([...PHASE_STATES].map((status) => [status, state.phases.filter((phase) => phase.status === status)]));
  const functional = state.reviews.functional;
  const security = state.reviews.security;
  return {
    version: riffVersion(),
    project: state.project,
    progress: { completed: phases.completed.length, total: state.phases.length },
    activeWave: state.activeWave,
    phases,
    nextReady: selectReadyPhase(state.phases),
    lastCommit: state.lastCommit ?? gitCommit,
    lastValidation: state.lastValidation,
    reviews: {
      functional: functional ? { ...functional, valid: receiptValidity(root, phaseById(state, functional.phase), functional) } : null,
      security: security ? { ...security, valid: receiptValidity(root, phaseById(state, security.phase), security) } : null,
    },
    securityFindings: observationList(state),
    humanAction: state.humanAction,
    events: recentEvents(root),
    model: state.model,
    validationNeeds: state.validationNeeds,
  };
}
