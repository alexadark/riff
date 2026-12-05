import { existsSync } from 'node:fs';
import path from 'node:path';
import { event } from '../core/events.mjs';
import { pathsFor } from '../core/paths.mjs';
import { readState, saveState, TERMINAL_PHASE_STATES, validateState } from '../core/state.mjs';
import { changedPlanFields, normalizeStringArray, readRoadmap } from '../roadmap.mjs';
import { localPath, phaseId } from '../safety.mjs';

export const usage = { wave: [
    "riff wave sync [--preserve-legacy-verification]",
  ] };

export function phaseIsReferenced(state, id) {
  const records = [
    state.activeWave,
    state.humanAction,
    state.lastValidation,
    state.reviews?.functional,
    state.reviews?.security,
    ...(Array.isArray(state.securityFindings) ? state.securityFindings : []),
  ];
  return records.some((record) => record?.phase === id);
}

export function phaseHasReceipt(root, id) {
  return ['functional', 'security'].some((type) => existsSync(localPath(root, path.join(pathsFor(root).receipts, `${phaseId(id)}-${type}.json`))));
}

export function phaseHasExecutionHistory(root, state, phase) {
  return phase.status !== 'ready'
    || Number(phase.attempts ?? 0) > 0
    || Boolean(phase.commit || phase.baseCommit || phase.checkpoint || phase.validation || phase.retryCandidate)
    || phaseIsReferenced(state, phase.id)
    || phaseHasReceipt(root, phase.id);
}

export function syncRoadmap(root, { preserveLegacyVerification = false } = {}) {
  const roadmap = readRoadmap(root);
  const state = readState(root);
  const old = new Map(state.phases.map((phase) => [phase.id, phase]));
  const incoming = new Set(roadmap.phases.map((phase) => phase.id));
  for (const prior of state.phases) {
    if (!incoming.has(prior.id) && phaseHasExecutionHistory(root, state, prior)) throw new Error(`cannot remove referenced phase ${prior.id}; preserve its history in the roadmap`);
  }
  const knownIds = new Set(roadmap.phases.map((phase) => phase.id));
  for (const phase of roadmap.phases) {
    const prior = old.get(phase.id);
    if (prior && ['active', ...TERMINAL_PHASE_STATES].includes(prior.status)) {
      // Older terminal records predate verificationRequired. An explicit compatibility
      // sync preserves that unknown historical contract; it never backfills evidence.
      const legacyVerification = preserveLegacyVerification
        && TERMINAL_PHASE_STATES.has(prior.status)
        && !Object.hasOwn(prior, 'verificationRequired');
      const changed = changedPlanFields(prior, phase, knownIds)
        .filter((field) => !(legacyVerification && field === 'verificationRequired'));
      if (changed.length) throw new Error(`cannot change normalized plan fields for ${prior.status} phase ${prior.id}: ${changed.join(', ')}`);
    }
  }
  const notes = [];
  const phases = roadmap.phases.map((phase) => {
    const prior = old.get(phase.id);
    if (!prior) return { ...phase, commit: null, attempts: 0, reason: null, blockerKind: null };
    const protectedPlan = ['active', ...TERMINAL_PHASE_STATES].includes(prior.status);
    const merged = protectedPlan ? { ...prior } : { ...prior, ...phase };
    if (protectedPlan) {
      // done_when and verify are frozen at activation. A phase that never had them gets them once,
      // since no contract existed to protect; a change to existing ones needs a recorded decision.
      for (const field of ['done_when', 'verify']) {
        const frozen = normalizeStringArray(prior[field]);
        if (!frozen.length && phase[field].length) { merged[field] = phase[field]; notes.push(`${prior.id}: added ${field} from ROADMAP.yaml (the phase had none)`); }
        else if (prior.status === 'active' && frozen.length && JSON.stringify(frozen) !== JSON.stringify(phase[field])) notes.push(`${prior.id}: ROADMAP.yaml ${field} differs from the contract frozen at activation; reviewers keep judging the frozen one. Record the reason for the change with riff wave decision ${prior.id} --type contract --note "..."`);
      }
    }
    return { ...merged, status: prior.status, commit: prior.commit ?? null, attempts: prior.attempts ?? 0, reason: prior.reason ?? null, blockerKind: prior.blockerKind ?? null };
  });
  const nextState = {
    ...state,
    project: { name: roadmap.project.name ?? null, objective: roadmap.project.objective ?? null },
    roadmap: { source: 'ROADMAP.yaml', format: roadmap.format, out_of_scope: roadmap.out_of_scope ?? [] },
    phases,
  };
  validateState(nextState);
  saveState(root, nextState);
  event(root, 'roadmap_synced', { phases: nextState.phases.length, preserveLegacyVerification, notes: notes.length ? notes : undefined });
  return { state: nextState, notes };
}

export function main({ root, options }) {
  const synced = syncRoadmap(root, { preserveLegacyVerification: options.preserve_legacy_verification === true });
  process.stdout.write(`${synced.state.phases.length} roadmap phases synchronized.\n${synced.notes.map((note) => `- ${note}\n`).join('')}`);
}
