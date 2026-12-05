import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { riffVersion, run } from './core/cli.mjs';
import { recentEvents } from './core/events.mjs';
import { candidateTree } from './core/git.mjs';
import { dependenciesComplete, phaseById, PHASE_STATES, readState } from './core/state.mjs';
import { pathsFor } from './core/paths.mjs';
import { proofVerdict } from './gates.mjs';
import { selectReadyPhase } from './phase-selection.mjs';
import { readRoadmap, STATUS_ALIASES } from './roadmap.mjs';

function bindable(port, host) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen({ port, host, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

// A silent or non-HTTP listener still owns its port. Never stop it by a saved PID.
// The dashboard listens on 127.0.0.1 only, and a wildcard bind succeeds beside such a listener,
// so the port is free only when both the wildcard and the loopback address can be bound.
export async function portAvailable(port) {
  return await bindable(port) && await bindable(port, '127.0.0.1');
}

// ---------- Roadmap as the dashboard shows it ----------

// The dashboard board has five columns; RIFF phase states map onto them.
const DASHBOARD_COLUMNS = {
  ready: 'todo', active: 'in-progress', completed: 'done', skipped: 'skipped',
  blocked: 'blocked', parked: 'blocked', awaiting_human: 'blocked',
};

const dashboardStatus = (value) => DASHBOARD_COLUMNS[STATUS_ALIASES[String(value ?? '').trim().toLowerCase()]] ?? 'todo';
const isSlugLike = (value) => typeof value === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(value);
const humanize = (slug) => slug.replace(/-/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
const slugify = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'phase';
const firstText = (...values) => values.find((value) => typeof value === 'string') ?? '';

// State and display folders of a RIFF project, wherever its state folder is (current or older name).
const stateFile = (root) => pathsFor(root).state;
const displayFolder = (root) => path.join(pathsFor(root).riff, 'dashboard', 'phases');

function folderSlug(root, id) {
  const directory = existsSync(stateFile(root))
    ? displayFolder(root)
    : path.join(root, '.planning', 'phases');
  try { return readdirSync(directory).find((entry) => entry.startsWith(`${id}-`))?.slice(id.length + 1) ?? null; }
  catch { return null; }
}

function liveStatuses(root) {
  try {
    const state = JSON.parse(readFileSync(stateFile(root), 'utf8'));
    return new Map((Array.isArray(state.phases) ? state.phases : []).map((phase) => [String(phase.id), phase.status]));
  } catch { return new Map(); }
}

const warned = new Set();

/**
 * The roadmap as the dashboard shows it, parsed by the same module as the CLI (`readRoadmap`).
 * Returns null when the project has no ROADMAP.yaml or the CLI can't read it (logged once per message).
 * Display fields the CLI doesn't normalize (slug, description order) come from the phases as written.
 */
export function dashboardRoadmap(root) {
  if (!existsSync(path.join(root, 'ROADMAP.yaml'))) return null;
  let roadmap;
  try { roadmap = readRoadmap(root); }
  catch (error) {
    const key = `${root}#${error.message}`;
    if (!warned.has(key)) { warned.add(key); console.warn(`[roadmap] ${root}: ${error.message}`); }
    return null;
  }
  const riffProject = existsSync(stateFile(root));
  const live = riffProject ? liveStatuses(root) : new Map();
  const phases = roadmap.phases.map((phase, index) => {
    const written = roadmap.rawPhases[index];
    const slug = isSlugLike(written.slug) ? written.slug
      : riffProject && phase.title ? slugify(phase.title)
      : folderSlug(root, phase.id) ?? (phase.title ? slugify(phase.title) : `phase-${phase.id}`);
    return {
      id: phase.id,
      slug,
      title: phase.title || humanize(slug),
      status: dashboardStatus(live.get(phase.id) ?? phase.status),
      priority: phase.priority,
      description: firstText(written.description, written.rationale, written.outcome, written.goal, written.demo),
      depends_on: phase.depends_on,
    };
  });
  // The board has always shown root `phase-*` entries sorted by identifier; keep that order.
  // `readRoadmap` keeps the written keys, so root entries show up as `phase-<id>` keys beside the phases.
  const writtenKeys = new Set(Object.keys(roadmap).map((key) => key.toLowerCase()));
  const rootEntries = phases.length > 0 && phases.every((phase) => writtenKeys.has(`phase-${phase.id.toLowerCase()}`));
  if (rootEntries) phases.sort((left, right) => left.id.localeCompare(right.id, undefined, { numeric: true }));
  const project = roadmap.project && typeof roadmap.project === 'object' ? roadmap.project : {};
  return {
    name: firstText(roadmap.name, project.name),
    description: firstText(roadmap.description, project.objective),
    phases,
  };
}

/** Folder of a phase's display artifacts, `<id>-<slug>` under the project's dashboard folder. */
export function dashboardPhaseDir(root, phase) {
  return existsSync(pathsFor(root).riff)
    ? path.join(displayFolder(root), `${phase.id}-${phase.slug}`)
    : path.join(root, '.planning', 'phases', `${phase.id}-${phase.slug}`);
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

// Whether the latest receipt of a review type holds for its phase's tree (the completed commit, else the staged
// candidate), decided by the gates' proofVerdict, so the board and `riff status` agree with completion.
function receiptValidity(root, state, type, receipt) {
  if (!receipt) return null;
  try {
    const phase = phaseById(state, receipt.phase);
    const tree = phase.status === 'completed' && phase.commit
      ? run('git', ['rev-parse', `${phase.commit}^{tree}`], { cwd: root })
      : candidateTree(root);
    return proofVerdict(root, state, { kind: type, phase, tree }).valid;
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
      functional: functional ? { ...functional, valid: receiptValidity(root, state, 'functional', functional) } : null,
      security: security ? { ...security, valid: receiptValidity(root, state, 'security', security) } : null,
    },
    securityFindings: observationList(state),
    humanAction: state.humanAction,
    events: recentEvents(root),
    model: state.model,
    validationNeeds: state.validationNeeds,
  };
}
