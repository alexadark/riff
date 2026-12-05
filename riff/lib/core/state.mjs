import { canRunBeside, selectReadyPhase } from '../phase-selection.mjs';
import { localPath, phaseId } from '../safety.mjs';
import { clip, now } from './cli.mjs';
import { event } from './events.mjs';
import { pathsFor, readJson, stateDirFor, writeJson } from './paths.mjs';

export const PHASE_STATES = new Set(['ready', 'active', 'completed', 'parked', 'blocked', 'awaiting_human', 'skipped']);
export const TERMINAL_PHASE_STATES = new Set(['completed', 'skipped']);

export function baseState() {
  return {
    version: 1,
    project: { name: null, objective: null },
    roadmap: { source: 'ROADMAP.yaml', out_of_scope: [] },
    phases: [],
    activeWave: null,
    lastCommit: null,
    lastValidation: null,
    reviews: { functional: null, security: null },
    securityFindings: [],
    humanAction: null,
    validationNeeds: [],
    model: null,
    discovery: null,
    deliveryReview: null,
    updatedAt: null,
  };
}

export function readState(root) {
  localPath(root, `${stateDirFor(root)}/state.json`);
  const state = readJson(pathsFor(root).state);
  validateState(state);
  return state;
}

export function saveState(root, state) {
  localPath(root, `${stateDirFor(root)}/state.json`);
  state.updatedAt = now();
  writeJson(pathsFor(root).state, state);
}

export function validateState(state) {
  if (!state || state.version !== 1 || !Array.isArray(state.phases)) throw new Error('state must use RIFF schema version 1');
  const ids = new Set();
  for (const phase of state.phases) {
    phaseId(phase.id);
    if (!phase.id || ids.has(phase.id)) throw new Error(`invalid or duplicate phase id: ${phase.id ?? '<missing>'}`);
    if (!PHASE_STATES.has(phase.status)) throw new Error(`invalid state for ${phase.id}: ${phase.status}`);
    ids.add(phase.id);
  }
  for (const phase of state.phases) {
    for (const dependency of phase.depends_on ?? []) {
      if (!ids.has(dependency)) throw new Error(`${phase.id} depends on unknown phase ${dependency}`);
    }
  }
  const byId = new Map(state.phases.map((phase) => [phase.id, phase]));
  const visiting = new Set();
  const visited = new Set();
  const visit = (id) => {
    if (visiting.has(id)) throw new Error(`dependency cycle detected at phase ${id}`);
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of byId.get(id).depends_on ?? []) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of ids) visit(id);
}

export function dependenciesComplete(state, phase) {
  const byId = new Map(state.phases.map((item) => [item.id, item]));
  return (phase.depends_on ?? []).every((id) => TERMINAL_PHASE_STATES.has(byId.get(id)?.status));
}

export function activePhases(state) {
  return state.phases.filter((phase) => phase.status === 'active');
}

// The lead stays the phase the wave started with; batch lists every active phase when several run together.
export function setActiveWave(state, lead) {
  const ids = activePhases(state).map((phase) => phase.id);
  if (!ids.length) { state.activeWave = null; return; }
  const phase = ids.includes(lead) ? lead : ids.includes(state.activeWave?.phase) ? state.activeWave.phase : ids[0];
  const { batch: _previous, ...wave } = state.activeWave ?? {};
  state.activeWave = { ...wave, phase, startedAt: wave.startedAt ?? now(), checkpointAt: now(), ...(ids.length > 1 ? { batch: ids } : {}) };
}

export function activeLabel(wave) {
  return wave?.batch?.join(', ') ?? wave?.phase ?? 'none';
}

export function inActiveWave(state, id) {
  return state.activeWave?.phase === id || Boolean(state.activeWave?.batch?.includes(id));
}

export function selectPhase(state, requested) {
  const active = activePhases(state);
  if (active.length) {
    const lead = active.find((phase) => phase.id === state.activeWave?.phase) ?? active[0];
    if (!requested) return lead;
    const hit = active.find((phase) => phase.id === requested);
    if (hit) return hit;
    const phase = state.phases.find((item) => item.id === requested);
    if (phase?.status === 'ready' && dependenciesComplete(state, phase) && canRunBeside(phase, active)) return phase;
    throw new Error(`phase ${lead.id} is active; resume or park it first (phases run side by side only when each declares owns paths that don't overlap)`);
  }
  if (requested) {
    const phase = state.phases.find((item) => item.id === requested);
    if (!phase) throw new Error(`unknown phase ${requested}`);
    if (phase.status !== 'ready' || !dependenciesComplete(state, phase)) throw new Error(`phase ${requested} is not ready`);
    return phase;
  }
  return selectReadyPhase(state.phases);
}

export function phaseById(state, id) {
  const phase = state.phases.find((item) => item.id === id);
  if (!phase) throw new Error(`unknown phase ${id}`);
  return phase;
}

export function markPhase(root, state, phase, status, reason = null, blockerKind = null) {
  phase.status = status;
  phase.reason = reason;
  phase.blockerKind = ['awaiting_human', 'blocked', 'parked'].includes(status) ? blockerKind : null;
  if (!activePhases(state).some((item) => item.id !== phase.id)) state.activeWave = null;
  setActiveWave(state, state.activeWave?.phase ?? phase.id);
  if (status === 'awaiting_human' || status === 'blocked' || status === 'parked') {
    state.humanAction = { phase: phase.id, status, kind: blockerKind, reason: reason ?? 'Human attention is required.' };
  } else if (state.humanAction?.phase === phase.id) state.humanAction = null;
  saveState(root, state);
  event(root, `phase_${status}`, { phase: phase.id, kind: blockerKind, reason });
}

export function activePhase(state, phase) {
  if (phase.status !== 'active' || !inActiveWave(state, phase.id) || !dependenciesComplete(state, phase)) throw new Error(`phase ${phase.id} must be active with completed dependencies`);
}

export const DECISION_LIMIT = 20;

export function addDecision(phase, { note, type = null, source = 'agent', at = now() }) {
  phase.decisions = [...(phase.decisions ?? []), { at, type, source, note: clip(note, 600) }].slice(-DECISION_LIMIT);
}
