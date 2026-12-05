import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { now, sha } from './core/cli.mjs';
import { event } from './core/events.mjs';
import { pathsFor } from './core/paths.mjs';
import { saveState } from './core/state.mjs';
import { readRoadmap } from './roadmap.mjs';
import { PERMISSION_KEYS, readRunContract } from './run-contract.mjs';

// The deferred queue (docs/specs/data-contracts.md, D-002 and D-006). A phase lists in ROADMAP.yaml the checks
// it can't prove locally (`verify_later`); completing the phase opens one entry per item under the state key
// `deferred`. An entry that is open or failed keeps the phases named in its `blocks` out of selection, and
// `riff finish --check` doesn't pass while one is open or failed. Entries are never removed.
// A roadmap without `verify_later` never creates the key, so it behaves as before.

export const NEEDS = ['production', 'third-party', 'human'];
const ITEM_KEYS = ['check', 'needs', 'blocks'];
// The phase field that selection reads: the ids of the unresolved entries that hold the phase back.
export const BLOCKED_FIELD = 'deferredBlockedBy';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// Validates the `verify_later` value of one phase. `knownIds` is a Set of the roadmap's phase ids, or null to
// skip that check. `dependsOn` maps each phase id to its `depends_on` list, or is null to skip the dependency
// check: the entry opens only when the source completes, so a blocked phase must depend on the source, directly or
// through other phases, or it could start first. Returns `{ check, needs, blocks }` items; throws naming the
// phase and the field at fault.
export function validateVerifyLater(phaseId, value, knownIds = null, dependsOn = null) {
  if (value === undefined || value === null) return [];
  const refuse = (field, problem) => { throw new Error(`ROADMAP.yaml phase ${phaseId}: ${field} ${problem}`); };
  if (!Array.isArray(value)) refuse('verify_later', 'must be a list of { check, needs, blocks } items');
  return value.map((item, index) => {
    const field = `verify_later[${index}]`;
    if (!isObject(item)) refuse(field, 'must be an object with check, needs and optionally blocks');
    for (const key of Object.keys(item)) if (!ITEM_KEYS.includes(key)) refuse(`${field}.${key}`, "isn't a field of a verify_later item");
    if (typeof item.check !== 'string' || !item.check.trim()) refuse(`${field}.check`, 'must be a non-empty string');
    if (!NEEDS.includes(item.needs)) refuse(`${field}.needs`, `must be one of ${NEEDS.join(', ')}`);
    const blocks = item.blocks ?? [];
    if (!Array.isArray(blocks) || !blocks.every((id) => typeof id === 'string' && id.trim())) refuse(`${field}.blocks`, 'must be a list of phase ids');
    for (const id of blocks) {
      if (knownIds && !knownIds.has(id)) refuse(`${field}.blocks`, `names ${id}, which isn't a phase of ROADMAP.yaml`);
      if (id === phaseId) refuse(`${field}.blocks`, 'names the phase itself');
      if (dependsOn && !dependsOnPhase(dependsOn, id, phaseId)) refuse(`${field}.blocks`, `names ${id}, which doesn't depend on ${phaseId} directly or through other phases; add ${phaseId} to the depends_on of ${id}`);
    }
    return { check: item.check.trim(), needs: item.needs, blocks: [...new Set(blocks)] };
  });
}

// Whether phase `id` reaches `source` through its `depends_on` lists.
function dependsOnPhase(dependsOn, id, source) {
  const seen = new Set();
  const pending = [...(dependsOn.get(id) ?? [])];
  while (pending.length) {
    const next = pending.pop();
    if (next === source) return true;
    if (seen.has(next)) continue;
    seen.add(next);
    pending.push(...(dependsOn.get(next) ?? []));
  }
  return false;
}

// The validated `verify_later` items of a phase, read from the raw phases of ROADMAP.yaml. A project without
// the file, or a roadmap that never mentions the field, has none, whatever else the file holds.
export function verifyLaterItems(root, phaseId) {
  const file = pathsFor(root).roadmap;
  if (!existsSync(file)) return [];
  let roadmap;
  try { roadmap = readRoadmap(root); }
  catch (error) {
    if (!readFileSync(file, 'utf8').includes('verify_later')) return [];
    throw error;
  }
  const raw = roadmap.rawPhases.find((phase) => phase.id === phaseId);
  const dependsOn = new Map(roadmap.rawPhases.map((phase) => [phase.id, Array.isArray(phase.depends_on) ? phase.depends_on : []]));
  return validateVerifyLater(phaseId, raw?.verify_later, new Set(dependsOn.keys()), dependsOn);
}

export const deferredEntries = (state) => (Array.isArray(state.deferred) ? state.deferred : []);
export const unresolved = (entry) => entry.status === 'open' || entry.status === 'fail';

const nextId = (entries) => `V-${String(entries.reduce((max, entry) => Math.max(max, Number(entry.id.slice(2)) || 0), 0) + 1).padStart(4, '0')}`;

// Writes on each phase the ids of the unresolved entries that block it, and removes the field where none does.
export function applyDeferredBlocks(state) {
  const holders = new Map();
  for (const entry of deferredEntries(state).filter(unresolved)) {
    for (const id of entry.blocks ?? []) holders.set(id, [...(holders.get(id) ?? []), entry.id]);
  }
  for (const phase of state.phases) {
    if (holders.has(phase.id)) phase[BLOCKED_FIELD] = holders.get(phase.id);
    else delete phase[BLOCKED_FIELD];
  }
}

// Opens one entry per `verify_later` item of a completed phase that has none yet for the same check, so running
// the completion again after a cut opens only what is missing. Returns the entries opened.
export function openDeferredFor(root, state, phase) {
  const items = verifyLaterItems(root, phase.id);
  if (!items.length) return [];
  const entries = deferredEntries(state);
  const opened = [];
  for (const item of items) {
    if (entries.some((entry) => entry.phase === phase.id && entry.check === item.check)) continue;
    const entry = { id: nextId(entries), phase: phase.id, check: item.check, needs: item.needs, blocks: item.blocks, status: 'open', evidence: null };
    entries.push(entry);
    opened.push(entry);
  }
  if (!opened.length) return [];
  state.deferred = entries;
  applyDeferredBlocks(state);
  saveState(root, state);
  for (const entry of opened) event(root, 'deferred_opened', { id: entry.id, phase: entry.phase, needs: entry.needs });
  return opened;
}

export function openedText(opened) {
  return opened.map((entry) => `Deferred: ${entry.id} opened for ${entry.phase}, needs ${entry.needs}${entry.blocks.length ? `, blocks ${entry.blocks.join(', ')}` : ''}: ${entry.check}\n`).join('');
}

// Closes an entry with its proof: the path and SHA-256 of an existing file, never its content. A failed entry
// stays unresolved and can be resolved again once corrected; a passed one is final.
export function resolveDeferred(root, state, id, { evidence, status }) {
  if (!['pass', 'fail'].includes(status)) throw new Error('--status must be pass or fail');
  if (typeof evidence !== 'string' || !evidence) throw new Error('--evidence FILE is required');
  const entry = deferredEntries(state).find((item) => item.id === id);
  if (!entry) throw new Error(`unknown deferred entry ${id}; see riff deferred list`);
  if (entry.status === 'pass') throw new Error(`${id} already passed`);
  const file = path.resolve(root, evidence);
  if (!existsSync(file) || !statSync(file).isFile()) throw new Error(`evidence file ${evidence} doesn't exist`);
  const relative = path.relative(root, file);
  entry.status = status;
  entry.evidence = { file: relative.startsWith('..') || path.isAbsolute(relative) ? file : relative, sha256: sha(readFileSync(file)), resolved_at: now() };
  applyDeferredBlocks(state);
  saveState(root, state);
  event(root, 'deferred_resolved', { id: entry.id, phase: entry.phase, needs: entry.needs, status });
  return entry;
}

const STATUS_TEXT = { open: 'open', fail: 'failed, needs a correction', pass: 'passed' };

export function listLine(entry) {
  const proof = entry.evidence ? `  evidence ${entry.evidence.file} ${entry.evidence.sha256.slice(0, 12)}` : '';
  return `${entry.id} ${STATUS_TEXT[entry.status] ?? entry.status}  ${entry.phase}  needs ${entry.needs}${entry.blocks?.length ? `  blocks ${entry.blocks.join(', ')}` : ''}  ${entry.check}${proof}`;
}

// Events that name a permission they held back, for the end-of-run list.
function heldBack(root) {
  const file = pathsFor(root).events;
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((line) => {
    try { const entry = JSON.parse(line); return typeof entry.permission === 'string' ? [entry] : []; } catch { return []; }
  });
}

// The single end-of-run list: unresolved deferred entries, the run contract's gestures due at the end of the run,
// and the permissions it withdraws with what each held back when an event records it.
export function endOfRunList(root, state) {
  const lines = deferredEntries(state).filter(unresolved).map((entry) => `- ${entry.id} ${entry.status === 'open' ? 'open' : 'failed and needs a correction'}, needs ${entry.needs}, from ${entry.phase}${entry.blocks?.length ? `, blocks ${entry.blocks.join(', ')}` : ''}: ${entry.check}`);
  let contract = null;
  try { contract = readRunContract(root); } catch (error) { lines.push(`- ${error.message}`); }
  if (contract) {
    for (const gesture of contract.human_gestures.filter((item) => item.when === 'end-of-run')) lines.push(`- Gesture${gesture.id ? ` ${gesture.id}` : ''} (end of run): ${gesture.what}`);
    const traces = heldBack(root);
    for (const key of PERMISSION_KEYS.filter((name) => contract.permissions[name] === false)) {
      const held = traces.filter((entry) => entry.permission === key).map((entry) => `${entry.type}${entry.phase ? ` (${entry.phase})` : ''}`);
      lines.push(`- Permission ${key} withdrawn${held.length ? `: held back ${[...new Set(held)].join(', ')}` : ''}`);
    }
  }
  return lines;
}

// What `riff finish --check` adds: nothing when the list is empty; the list when every entry is resolved; an
// error carrying the list while an entry is open or failed.
export function finishCheckText(root, state) {
  const lines = endOfRunList(root, state);
  if (!lines.length) return '';
  const text = `End-of-run list (${lines.length}):\n${lines.join('\n')}\n`;
  const pending = deferredEntries(state).filter(unresolved).length;
  if (pending) throw new Error(`${pending} deferred ${pending === 1 ? 'entry is' : 'entries are'} still open or failed; resolve each with riff deferred resolve ID --evidence FILE --status pass|fail before finishing.\n${text}`);
  return text;
}
