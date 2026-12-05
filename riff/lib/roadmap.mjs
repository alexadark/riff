import { readFileSync } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { pathsFor } from './core/paths.mjs';
import { validateState } from './core/state.mjs';

export const ROADMAP_PRIORITIES = new Set(['P0', 'P1', 'P2', 'P3']);

export const SENSITIVE_WORDS = /auth|authori[sz]|tenant|user data|secret|payment|migration|public api|callback|webhook/i;

export const PRIORITY_ALIASES = {
  p0: 'P0', critical: 'P0', urgent: 'P0',
  p1: 'P1', high: 'P1',
  p2: 'P2', medium: 'P2', normal: 'P2',
  p3: 'P3', low: 'P3',
};

export const STATUS_ALIASES = {
  ready: 'ready', todo: 'ready', pending: 'ready', planned: 'ready',
  active: 'active', 'in-progress': 'active', in_progress: 'active', inprogress: 'active', wip: 'active',
  completed: 'completed', complete: 'completed', done: 'completed', shipped: 'completed',
  skipped: 'skipped', rejected: 'skipped', cancelled: 'skipped', canceled: 'skipped',
  parked: 'parked', blocked: 'blocked', awaiting_human: 'awaiting_human',
};

export function normalizeRoadmapPriority(value, required, id) {
  const priority = PRIORITY_ALIASES[String(value ?? '').trim().toLowerCase()] ?? null;
  if (required && !ROADMAP_PRIORITIES.has(priority)) throw new Error(`ROADMAP.yaml phase ${id} requires priority P0, P1, P2, or P3`);
  return priority;
}

export function normalizeRoadmapStatus(value, id) {
  const status = STATUS_ALIASES[String(value ?? 'ready').trim().toLowerCase()];
  if (!status) throw new Error(`ROADMAP.yaml phase ${id} has unsupported status ${value}`);
  return status;
}

// An unquoted list item such as `- waits for: the provider` is parsed by YAML as a one-key mapping;
// it is read back as the sentence that was written, never stored as an object.
export function listItemText(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  const entries = Object.entries(item);
  if (entries.length !== 1 || (entries[0][1] !== null && typeof entries[0][1] === 'object')) return item;
  const [key, value] = entries[0];
  return value === null ? `${key}:` : `${key}: ${value}`;
}

export function normalizeStringArray(value) {
  return Array.isArray(value) ? value.map(listItemText).map(String).map((item) => item.trim()).filter(Boolean) : [];
}

export function normalizePhase(id, phase, canonical) {
  const title = String(phase.title ?? phase.name ?? '').trim();
  const outcome = String(phase.outcome ?? phase.description ?? phase.rationale ?? phase.goal ?? '').trim();
  const risks = normalizeStringArray(phase.risks);
  return {
    id,
    title,
    outcome,
    demo: String(phase.demo ?? '').trim(),
    priority: normalizeRoadmapPriority(phase.priority, canonical, id),
    depends_on: normalizeStringArray(phase.depends_on),
    blocking_edges: normalizeStringArray(phase.blocking_edges),
    risks,
    sensitive: Boolean(phase.sensitive || SENSITIVE_WORDS.test(`${title} ${outcome} ${risks.join(' ')}`)),
    verificationRequired: Boolean(phase.smoke_test === true || phase.verification_required || phase.verification?.required || (Array.isArray(phase.mode) ? phase.mode : [phase.mode]).includes('HITL')),
    status: normalizeRoadmapStatus(phase.status, id),
    done_when: normalizeStringArray(phase.done_when),
    verify: normalizeStringArray(phase.verify),
    owns: normalizeStringArray(phase.owns),
  };
}

export const NORMALIZED_PLAN_FIELDS = [
  'title',
  'outcome',
  'demo',
  'priority',
  'depends_on',
  'blocking_edges',
  'risks',
  'sensitive',
  'verificationRequired',
];

export function normalizedPlan(phase, knownIds) {
  const normalized = normalizePhase(phase.id, phase, false);
  if (Object.hasOwn(phase, 'verificationRequired')) normalized.verificationRequired = Boolean(phase.verificationRequired);
  normalized.depends_on = normalizeStringArray(normalized.depends_on).map((dependency) => {
    if (knownIds.has(dependency)) return dependency;
    const unprefixed = dependency.replace(/^phase-/i, '');
    if (knownIds.has(unprefixed)) return unprefixed;
    const prefixed = `phase-${dependency}`;
    return knownIds.has(prefixed) ? prefixed : dependency;
  });
  return normalized;
}

export function normalizeStoredPlanField(field, normalized) {
  if (field === 'depends_on') {
    return normalizeStringArray(normalized[field]);
  }
  if (field === 'blocking_edges' || field === 'risks') return normalizeStringArray(normalized[field]);
  if (field === 'sensitive' || field === 'verificationRequired') return Boolean(normalized[field]);
  return normalized[field];
}

export function changedPlanFields(prior, incoming, knownIds) {
  const priorPlan = normalizedPlan(prior, knownIds);
  const incomingPlan = normalizedPlan(incoming, knownIds);
  // A record synced before list items kept their sentence holds '[object Object]' where the sentence now is.
  for (const field of ['blocking_edges', 'risks']) {
    const before = priorPlan[field];
    const after = incomingPlan[field];
    if (before.length === after.length) priorPlan[field] = before.map((item, index) => (item === '[object Object]' ? after[index] : item));
  }
  return NORMALIZED_PLAN_FIELDS.filter((field) => {
    const priorValue = normalizeStoredPlanField(field, priorPlan);
    const incomingValue = normalizeStoredPlanField(field, incomingPlan);
    return JSON.stringify(priorValue) !== JSON.stringify(incomingValue);
  });
}

export function readRoadmap(root) {
  const file = pathsFor(root).roadmap;
  let roadmap;
  try { roadmap = YAML.parse(readFileSync(file, 'utf8')); }
  catch (error) { throw new Error(`ROADMAP.yaml cannot be parsed: ${error.message}`); }
  if (!roadmap || typeof roadmap !== 'object' || Array.isArray(roadmap)) throw new Error('ROADMAP.yaml must contain a mapping');

  const canonical = roadmap.version === 1 && roadmap.project && Array.isArray(roadmap.phases);
  const claudeArray = !canonical && Array.isArray(roadmap.phases);
  const legacyEntries = Object.entries(roadmap).filter(([key, value]) => /^phase-[A-Za-z0-9._-]+$/i.test(key) && value && typeof value === 'object' && !Array.isArray(value));
  if (!canonical && !claudeArray && legacyEntries.length === 0) throw new Error('ROADMAP.yaml must contain either version/project/phases or Claude phase-* entries');

  const phases = canonical || claudeArray
    ? roadmap.phases.map((phase, index) => normalizePhase(String(phase.id ?? index + 1), phase, canonical))
    : legacyEntries.map(([key, phase]) => normalizePhase(key.replace(/^phase-/i, ''), phase, false));
  const ids = new Set(phases.map((phase) => phase.id));
  phases.forEach((phase) => {
    phase.depends_on = phase.depends_on.map((dependency) => {
      if (ids.has(dependency)) return dependency;
      const unprefixed = dependency.replace(/^phase-/i, '');
      if (ids.has(unprefixed)) return unprefixed;
      const prefixed = `phase-${dependency}`;
      return ids.has(prefixed) ? prefixed : dependency;
    });
  });
  validateState({ version: 1, phases });
  const project = canonical
    ? roadmap.project
    : {
        name: typeof roadmap.name === 'string' ? roadmap.name : path.basename(root),
        objective: typeof roadmap.description === 'string' ? roadmap.description : null,
      };
  // The phases as written, unknown fields included, under their normalized ids: a feature reads its own
  // field here instead of adding it to the normalization.
  const written = canonical || claudeArray ? roadmap.phases : legacyEntries.map(([, phase]) => phase);
  const rawPhases = written.map((phase, index) => ({ ...phase, id: phases[index].id, ...(Array.isArray(phase.blocking_edges) ? { blocking_edges: phase.blocking_edges.map(listItemText) } : {}) }));
  return { ...roadmap, format: canonical ? 'codex' : 'claude', project, phases, rawPhases, out_of_scope: normalizeStringArray(roadmap.out_of_scope) };
}
