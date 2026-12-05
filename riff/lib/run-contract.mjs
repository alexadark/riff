import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { event } from './core/events.mjs';
import { pathsFor, readJson } from './core/paths.mjs';
import { TERMINAL_PHASE_STATES } from './core/state.mjs';
import { currentRun } from './run.mjs';
import { readRoadmap } from './roadmap.mjs';

// The run contract (docs/specs/data-contracts.md, D-001): the accesses each phase needs, the permissions given
// in advance, the review policies and the human gestures. The planning skills write it; the CLI only reads it.
// A project without the file behaves as before.
//
// Secrets: an `env` access is tested for presence only, a `command` access runs without a shell with its output
// discarded, and a `url` access compares the status only and never carries credentials: user info is refused, and
// an authenticated check is a `command` access that reads its credentials from the environment. Results and
// messages never carry a value, a command's output, a response body or header, or a URL's path or query string.

export const RUN_CONTRACT_FILE = 'docs/specs/run-contract.json';
// The only permissions the contract can grant. A destructive operation has no key, and an unknown key is refused.
export const PERMISSION_KEYS = ['preview_deploy', 'additive_database_change', 'production_deploy'];
const ACCESS_KINDS = { env: 'name', command: 'argv', url: 'url', file: 'path' };
const ON_REVIEW_LIMIT = ['best-attempt', 'park'];
const REVIEW_MODES = ['blocking', 'background'];
const GESTURE_TIMES = ['before-launch', 'end-of-run'];
const TOP_LEVEL = ['version', 'accesses', 'permissions', 'on_review_limit', 'review_mode', 'sensitive_paths', 'human_gestures'];
const COMMAND_TIMEOUT_MS = 20_000;
const URL_TIMEOUT_MS = 10_000;

class ContractError extends Error {}
const refuse = (field, problem) => { throw new ContractError(`${field} ${problem}`); };
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonEmptyString = (value) => typeof value === 'string' && value.trim() !== '';
const oneOf = (field, value, allowed, fallback) => {
  if (value === undefined) return fallback;
  if (!allowed.includes(value)) refuse(field, `must be one of ${allowed.join(', ')}`);
  return value;
};
const onlyKeys = (field, value, allowed) => {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) refuse(`${field ? `${field}.` : ''}${key}`, 'is not a field of the run contract');
};

function phaseList(field, value, phaseIds) {
  if (!Array.isArray(value) || value.length === 0 || !value.every(nonEmptyString)) refuse(field, 'must be a non-empty list of phase ids, or ["*"] for every phase');
  if (value.includes('*')) {
    if (value.length !== 1) refuse(field, 'must be ["*"] alone or a list of phase ids');
    return value;
  }
  if (phaseIds) for (const id of value) if (!phaseIds.has(id)) refuse(field, `names ${id}, which isn't a phase of ROADMAP.yaml`);
  return value;
}

// The URL as it may be shown: scheme, host and port only, since a path or query string can carry a token.
function displayUrl(value) {
  try { return new URL(value).origin; } catch { return '(invalid URL)'; }
}

function validateAccess(access, index, seen, phaseIds) {
  const field = `accesses[${index}]`;
  if (!isObject(access)) refuse(field, 'must be an object');
  if (typeof access.id !== 'string' || !/^A-\d{3}$/.test(access.id)) refuse(`${field}.id`, 'must look like A-001');
  if (seen.has(access.id)) refuse(`${field}.id`, `must be unique; ${access.id} is used twice`);
  seen.add(access.id);
  const phases = phaseList(`${field}.phases`, access.phases, phaseIds);
  if (!Object.hasOwn(ACCESS_KINDS, access.kind)) refuse(`${field}.kind`, `must be one of ${Object.keys(ACCESS_KINDS).join(', ')}`);
  const target = ACCESS_KINDS[access.kind];
  onlyKeys(field, access, ['id', 'phases', 'kind', 'purpose', target, ...(access.kind === 'url' ? ['expect_status'] : [])]);
  if (access.purpose !== undefined && typeof access.purpose !== 'string') refuse(`${field}.purpose`, 'must be a string');
  const result = { id: access.id, phases, kind: access.kind, purpose: access.purpose ?? null };
  if (access.kind === 'env') {
    if (typeof access.name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(access.name)) refuse(`${field}.name`, 'must be an environment variable name');
    result.name = access.name;
  } else if (access.kind === 'command') {
    if (!Array.isArray(access.argv) || access.argv.length === 0 || !access.argv.every((item) => typeof item === 'string') || !nonEmptyString(access.argv[0])) refuse(`${field}.argv`, 'must be a non-empty list of strings, run without a shell');
    result.argv = access.argv;
  } else if (access.kind === 'url') {
    let url = null;
    try { url = new URL(access.url); } catch { /* refused below */ }
    if (!url || !['http:', 'https:'].includes(url.protocol)) refuse(`${field}.url`, 'must be an http or https URL');
    if (url.username || url.password) refuse(`${field}.url`, 'must not carry user info; check an authenticated URL with a command access that reads its credentials from the environment');
    result.url = access.url;
    const status = access.expect_status ?? 200;
    if (!Number.isInteger(status) || status < 100 || status > 599) refuse(`${field}.expect_status`, 'must be an HTTP status between 100 and 599');
    result.expect_status = status;
  } else {
    if (!nonEmptyString(access.path)) refuse(`${field}.path`, 'must be a file path');
    result.path = access.path;
  }
  return result;
}

function validateGesture(gesture, index, seen, phaseIds) {
  const field = `human_gestures[${index}]`;
  if (!isObject(gesture)) refuse(field, 'must be an object');
  onlyKeys(field, gesture, ['id', 'when', 'what', 'phases']);
  if (gesture.id !== undefined) {
    if (typeof gesture.id !== 'string' || !/^G-\d{3}$/.test(gesture.id)) refuse(`${field}.id`, 'must look like G-001');
    if (seen.has(gesture.id)) refuse(`${field}.id`, `must be unique; ${gesture.id} is used twice`);
    seen.add(gesture.id);
  }
  if (!GESTURE_TIMES.includes(gesture.when)) refuse(`${field}.when`, `must be one of ${GESTURE_TIMES.join(', ')}`);
  if (!nonEmptyString(gesture.what)) refuse(`${field}.what`, 'must say what to do');
  return { id: gesture.id ?? null, when: gesture.when, what: gesture.what, phases: gesture.phases === undefined ? ['*'] : phaseList(`${field}.phases`, gesture.phases, phaseIds) };
}

// Validates a parsed contract and returns it with its defaults. `phaseIds` is a Set of the roadmap's phase
// ids, or null to skip that check. Throws an Error naming the field at fault, never a value.
export function validateRunContract(raw, phaseIds = null) {
  if (!isObject(raw)) refuse('the file', 'must contain a JSON object');
  onlyKeys('', raw, TOP_LEVEL);
  if (raw.version !== 1) refuse('version', 'must be 1');
  if (raw.accesses !== undefined && !Array.isArray(raw.accesses)) refuse('accesses', 'must be a list');
  const accessIds = new Set();
  const accesses = (raw.accesses ?? []).map((access, index) => validateAccess(access, index, accessIds, phaseIds));
  if (raw.permissions !== undefined && !isObject(raw.permissions)) refuse('permissions', 'must be an object');
  const permissions = {};
  for (const [key, value] of Object.entries(raw.permissions ?? {})) {
    if (!PERMISSION_KEYS.includes(key)) refuse(`permissions.${key}`, `isn't a permission the contract can grant; the only keys are ${PERMISSION_KEYS.join(', ')}`);
    if (typeof value !== 'boolean') refuse(`permissions.${key}`, 'must be true or false');
  }
  for (const key of PERMISSION_KEYS) permissions[key] = raw.permissions?.[key] ?? true;
  if (raw.sensitive_paths !== undefined && (!Array.isArray(raw.sensitive_paths) || !raw.sensitive_paths.every(nonEmptyString))) refuse('sensitive_paths', 'must be a list of path prefixes');
  if (raw.human_gestures !== undefined && !Array.isArray(raw.human_gestures)) refuse('human_gestures', 'must be a list');
  const gestureIds = new Set();
  return {
    version: 1,
    accesses,
    permissions,
    on_review_limit: oneOf('on_review_limit', raw.on_review_limit, ON_REVIEW_LIMIT, 'best-attempt'),
    review_mode: oneOf('review_mode', raw.review_mode, REVIEW_MODES, 'blocking'),
    sensitive_paths: raw.sensitive_paths ?? [],
    human_gestures: (raw.human_gestures ?? []).map((gesture, index) => validateGesture(gesture, index, gestureIds, phaseIds)),
  };
}

const runContractFile = (root) => path.join(root, RUN_CONTRACT_FILE);
export const hasRunContract = (root) => existsSync(runContractFile(root));

// The phases RIFF knows: the state's when it exists, otherwise the roadmap's.
function knownPhases(root) {
  try {
    const state = readJson(pathsFor(root).state, false);
    if (Array.isArray(state?.phases)) return state.phases;
  } catch { /* fall back to the roadmap */ }
  try { return readRoadmap(root).phases; } catch { return null; }
}

// The phase ids an access may name: the roadmap's, or the state's when the roadmap can't be read.
function roadmapPhaseIds(root) {
  try { return new Set(readRoadmap(root).phases.map((phase) => phase.id)); } catch { /* fall back to the state */ }
  const phases = knownPhases(root);
  return phases ? new Set(phases.map((phase) => phase.id)) : null;
}

// The stable reader for every phase that uses the contract: the parsed contract with its defaults, or null when
// the project has no contract. An invalid file throws an Error naming the field at fault.
export function readRunContract(root) {
  const file = runContractFile(root);
  if (!existsSync(file)) return null;
  let raw;
  // A parse error message can quote the file's content, so it isn't passed on.
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch { throw new Error(`invalid run contract ${RUN_CONTRACT_FILE}: the file is not valid JSON`); }
  try { return validateRunContract(raw, roadmapPhaseIds(root)); }
  catch (error) {
    if (error instanceof ContractError) throw new Error(`invalid run contract ${RUN_CONTRACT_FILE}: ${error.message}`);
    throw error;
  }
}

const appliesTo = (phases, ids) => phases.includes('*') ? ids.length > 0 : phases.some((id) => ids.includes(id));

function unfinishedPhaseIds(root) {
  return (knownPhases(root) ?? []).filter((phase) => !TERMINAL_PHASE_STATES.has(phase.status)).map((phase) => phase.id);
}

// Probe run in a child process so the CLI stays synchronous. The URL arrives on stdin, not in the arguments;
// only the status code is written back. The probe sends no credentials.
const URL_PROBE = `let input = '';
process.stdin.on('data', (chunk) => { input += chunk; }).on('end', async () => {
  try {
    const response = await fetch(new URL(input), { redirect: 'manual', signal: AbortSignal.timeout(${URL_TIMEOUT_MS}) });
    process.stdout.write(String(response.status));
    process.exit(0);
  } catch { process.exit(2); }
});`;

function checkUrl(access) {
  const result = spawnSync(process.execPath, ['-e', URL_PROBE], { input: access.url, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], timeout: URL_TIMEOUT_MS + 2_000 });
  const status = /^\d{3}$/.test(result.stdout ?? '') ? Number(result.stdout) : null;
  if (status === null) return { ok: false, detail: result.error?.code === 'ETIMEDOUT' ? 'no answer in time' : 'no answer' };
  return status === access.expect_status ? { ok: true, detail: `answered ${status}` } : { ok: false, detail: `answered ${status}, expected ${access.expect_status}` };
}

function checkCommand(root, access) {
  const [command, ...args] = access.argv;
  const result = spawnSync(command, args, { cwd: root, stdio: 'ignore', shell: false, timeout: COMMAND_TIMEOUT_MS, windowsHide: true });
  if (result.error?.code === 'ENOENT') return { ok: false, detail: 'command not found' };
  if (result.error?.code === 'ETIMEDOUT' || (result.status === null && result.signal)) return { ok: false, detail: `no exit within ${COMMAND_TIMEOUT_MS / 1000}s` };
  if (result.error) return { ok: false, detail: 'could not run' };
  return result.status === 0 ? { ok: true, detail: 'exit 0' } : { ok: false, detail: `exit ${result.status}` };
}

// Tests one access. The result carries only the id, the kind, a safe label and the outcome.
function checkAccess(root, access) {
  let outcome;
  let label;
  if (access.kind === 'env') {
    label = access.name;
    outcome = Object.hasOwn(process.env, access.name) && process.env[access.name] !== '' ? { ok: true, detail: 'set' } : { ok: false, detail: 'not set' };
  } else if (access.kind === 'command') {
    label = path.basename(access.argv[0]);
    outcome = checkCommand(root, access);
  } else if (access.kind === 'url') {
    label = displayUrl(access.url);
    outcome = checkUrl(access);
  } else {
    label = access.path;
    outcome = existsSync(path.resolve(root, access.path)) ? { ok: true, detail: 'exists' } : { ok: false, detail: 'not found' };
  }
  return { id: access.id, kind: access.kind, label, purpose: access.purpose, ...outcome };
}

export function formatAccessResult(result) {
  return `${result.id} ${result.kind} ${result.label}: ${result.ok ? 'ok' : `missing, ${result.detail}`}${result.purpose ? ` (${result.purpose})` : ''}`;
}

// Tests the accesses needed by the given phases.
function checkAccesses(root, contract, phaseIds) {
  return contract.accesses.filter((access) => appliesTo(access.phases, phaseIds)).map((access) => checkAccess(root, access));
}

// What `riff preflight` tests: every access of a phase that isn't finished.
export function preflight(root, contract = readRunContract(root)) {
  if (!contract) return null;
  const phases = unfinishedPhaseIds(root);
  return {
    results: checkAccesses(root, contract, phases),
    gestures: contract.human_gestures.filter((gesture) => gesture.when === 'before-launch' && appliesTo(gesture.phases, phases)),
  };
}

// Called by `wave activate` before anything changes. The activation that opens a run tests every access of every
// unfinished phase, like preflight; an activation inside an open run tests the accesses of its own phase.
// Throws with the list when one is missing. A project without a contract passes.
export function assertAccessesForActivation(root, state, phaseId) {
  const contract = readRunContract(root);
  if (!contract) return;
  const opening = !currentRun(state);
  const results = opening ? preflight(root, contract).results : checkAccesses(root, contract, [phaseId]);
  const missing = results.filter((result) => !result.ok);
  if (!missing.length) return;
  event(root, 'activation_refused', { phase: phaseId, reason: 'missing-access', missing: missing.map((result) => result.id) });
  const scope = opening ? 'The first activation of a run needs every access of the unfinished phases' : `${phaseId} needs its accesses`;
  throw new Error(`${scope}; ${missing.length} missing. Provide them, check with riff preflight, then activate again.\n${results.map(formatAccessResult).join('\n')}`);
}

export function permissionSummary(permissions) {
  return PERMISSION_KEYS.map((key) => `${key}=${permissions[key] ? 'granted' : 'withdrawn'}`).join(', ');
}

// The deployment permissions as the delivery policy shows them: null without a contract. An invalid contract
// grants nothing until it is fixed.
export function contractPermissions(root) {
  if (!hasRunContract(root)) return null;
  try {
    const { permissions } = readRunContract(root);
    return { permissions, error: null };
  } catch (error) {
    return { permissions: Object.fromEntries(PERMISSION_KEYS.map((key) => [key, false])), error: error.message };
  }
}

// What the session-start context and `riff wave context` state about the contract.
export function runContractContext(root) {
  if (!hasRunContract(root)) return null;
  try {
    const contract = readRunContract(root);
    return { file: RUN_CONTRACT_FILE, permissions: contract.permissions, destructive_operations: 'never granted in advance', on_review_limit: contract.on_review_limit, review_mode: contract.review_mode, sensitive_paths: contract.sensitive_paths, accesses: contract.accesses.length };
  } catch (error) {
    return { file: RUN_CONTRACT_FILE, error: error.message };
  }
}
