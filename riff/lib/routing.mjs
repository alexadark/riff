import { readFileSync } from 'node:fs';
import { listModules } from './core/cli.mjs';
import { receiptFor } from './core/evidence.mjs';
import { pathsFor, readJson } from './core/paths.mjs';
import { briefPath } from './briefs.mjs';
import { reviewTypesFor, storedReviewValid } from './gates.mjs';
import { loadCatalog } from './model-advice.mjs';
import { changedLines, deltaBase, reviewLimits } from './review/rounds.mjs';
import { readRunContract } from './run-contract.mjs';
import { localPath } from './safety.mjs';

// Routing: who does a worker action and which reviews a phase needs. The pilot (riff/lib/pilot) asks this module
// for everything it puts in an action's `role`, `profile` and `brief`, and for the review types and mode; routing
// rules change here, never in the transition table. This module names roles only: the profile of a role for each
// host is data in the catalog (riff/references/model-profiles.json, `roles.hosts`), and a project overrides a role
// with `workers.roles` in its configuration. See riff/references/model-routing.md.
//
// The decisions read only the facts. `routingFacts` gathers the part of the facts routing needs (the current host,
// the project's overrides, the sensitive paths of the run contract, which reviews can be a delta); without it the
// host comes from the environment and nothing else is known, which is the behavior before routing facts existed.

export const WORKER_ROLES = ['read', 'bounded-change', 'whole-phase', 'hard-diagnosis'];
export const REVIEW_TYPES = ['functional', 'security', 'delivery', 'discovery'];
export const reviewRole = (type) => `${type}-review`;
export const ROLE_NAMES = [...WORKER_ROLES, ...REVIEW_TYPES.map(reviewRole)];

// The role of each worker action: building a phase is whole-phase work, a correction after a failed validation or
// review is a bounded change.
export const ROLES = { build: 'whole-phase', fix: 'bounded-change' };

// Each module of riff/lib/hosts/agents says whether the environment is a session of its host (`detects`).
const HOSTS = await Promise.all(listModules(new URL('./hosts/agents/', import.meta.url)).map(async (name) => ({ name, module: await import(new URL(`./hosts/agents/${name}.mjs`, import.meta.url)) })));

// The host integration whose session runs this process, or null when none recognizes the environment.
export function currentHost(env = process.env) {
  return HOSTS.find((host) => host.module.detects?.(env))?.name ?? null;
}

let roleTable = null;
const catalogRoles = () => {
  roleTable ??= loadCatalog().roles?.hosts ?? {};
  return roleTable;
};

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// `workers.roles` of the project configuration: `{ <role>: "<profile>" }` for every host, or
// `{ <role>: { <host>: "<profile>" } }` for some hosts. Absent: the catalog decides.
function workerOverrides(config) {
  const roles = config?.workers?.roles;
  return isObject(roles) ? roles : {};
}

const routingOf = (facts) => facts?.routing ?? { host: currentHost(), roles: {} };

// The profile of a role on the facts' host: the project's override, else the catalog, else null.
export function profileFor(role, facts) {
  const { host = null, roles = {} } = routingOf(facts);
  const override = roles[role];
  if (typeof override === 'string' && override.trim()) return override;
  if (isObject(override) && host && typeof override[host] === 'string' && override[host].trim()) return override[host];
  return (host && catalogRoles()[host]?.[role]) || null;
}

// The worker of a `build` or `fix` action: `{ role, profile, brief }`, where `brief` is the file `riff brief make`
// writes for the phase (routing never writes it). Other actions get nulls.
export function workerFor(action, phase, facts) {
  const role = ROLES[action] ?? null;
  if (!role) return { role: null, profile: null, brief: null };
  return { role, profile: profileFor(role, facts), brief: briefPath(facts?.stateDir, phase.id) };
}

// A path declared sensitive in the run contract is a prefix at a path boundary: `src/billing` covers
// `src/billing/charge.js`, not `src/billing-docs.md`.
const under = (file, prefix) => {
  const base = prefix.replace(/\/+$/, '');
  return file === base || file.startsWith(`${base}/`);
};

// The reviews a phase needs for its candidate: `{ types, mode, profiles }`. The review table: functional always,
// security when the phase is sensitive (the completion gate's own rule, gates.reviewTypesFor) or when the candidate
// touches a path of `sensitive_paths`. `mode` is `delta` when every type can be reviewed as a delta (a passing
// review of the same phase and type and a diff of at most `deltaMaxLines`, as `riff review run` decides), `full`
// otherwise, and null when the facts don't say. `profiles` names the review role's profile per type.
export function reviewsFor(phase, facts) {
  const routing = facts?.routing ?? {};
  const changed = facts?.phases?.[phase.id]?.changed ?? [];
  const sensitive = routing.sensitivePaths ?? [];
  const types = [...reviewTypesFor(phase)];
  if (!types.includes('security') && changed.some((file) => sensitive.some((prefix) => under(file, prefix)))) types.push('security');
  const deltas = routing.delta?.[phase.id];
  const mode = deltas ? (types.every((type) => deltas[type] === true) ? 'delta' : 'full') : null;
  return { types, mode, profiles: Object.fromEntries(types.map((type) => [type, profileFor(reviewRole(type), facts)])) };
}

function readJsonQuietly(root, relative) {
  try { return JSON.parse(readFileSync(localPath(root, relative), 'utf8')); } catch { return null; }
}

// Whether `riff review run` would review this phase and type as a delta for the candidate: the rule of
// review/targets/phase.mjs (deltaFor), built from the same helpers.
function deltaReview(root, state, phase, type, candidate, limits) {
  const previous = receiptFor(root, phase, type);
  if (!candidate || !previous || !storedReviewValid(root, previous, type, previous.candidate)) return false;
  const base = deltaBase(phase, type, candidate, previous, readJsonQuietly(root, previous.evidence?.path));
  if (!base) return false;
  const siblings = (state.activeWave?.batch ?? []).filter((id) => id !== phase.id);
  const pathspec = siblings.length > 0 && phase.owns?.length > 0 ? phase.owns : [];
  const lines = changedLines(root, base, candidate, pathspec);
  return lines !== null && lines <= limits.deltaMaxLines;
}

// The routing part of the pilot's facts, read once per decision:
// { host, roles, sensitivePaths, delta: { [phase id]: { functional, security } } } for the active phases and the
// staged candidate.
export function routingFacts(root, state, staged, env = process.env) {
  const config = readJson(pathsFor(root).config, false) ?? {};
  const contract = readRunContract(root);
  const limits = reviewLimits(root);
  const delta = {};
  for (const phase of state.phases.filter((item) => item.status === 'active')) {
    delta[phase.id] = Object.fromEntries(['functional', 'security'].map((type) => [type, deltaReview(root, state, phase, type, staged, limits)]));
  }
  return { host: currentHost(env), roles: workerOverrides(config), sensitivePaths: contract?.sensitive_paths ?? [], delta };
}
