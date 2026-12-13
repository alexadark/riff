import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { now } from '../core/cli.mjs';
import { event } from '../core/events.mjs';
import { isLockBusy, withLockWithin } from '../core/lock.mjs';
import { pathsFor } from '../core/paths.mjs';
import { activePhases, markPhase, readState, saveState } from '../core/state.mjs';
import { observationList } from '../dashboard.mjs';
import { noteHook } from '../run.mjs';
import { ownsOverlap } from '../phase-selection.mjs';
import { orphanFinding, plainFinding, scanFile } from '../safety.mjs';
import { separateWork, separationText } from '../wave/park.mjs';

// The hook takes the state lock itself (no `locked` export): when another command holds it, the scan still runs.
// Hosts give this hook 10 seconds; waiting at most 2 for the lock leaves the rest for Node and the scan, and
// keeps an edit made during a long validation from waiting longer than that.
const LOCK_WAIT_MS = 2_000;

// Only the files this tool call named. Bash calls name none; the pre-commit hook scans what they staged.
function changedFiles(root, payload) {
  const files = new Set();
  const input = payload?.tool_input ?? {};
  for (const key of ['file_path', 'notebook_path', 'path']) if (typeof input[key] === 'string' && input[key].trim()) files.add(input[key].trim());
  const patch = [input.command, input.input, input.patch].filter((value) => typeof value === 'string').join('\n');
  for (const match of patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm)) files.add((match[1] ?? match[2]).trim());
  return [...files].map((file) => path.resolve(root, file)).filter((file) => file.startsWith(`${root}${path.sep}`) && existsSync(file) && statSync(file).isFile());
}

// A HIGH or CRITICAL finding stops its phase the way `riff wave park --kind validation-failure` does
// (wave/park.mjs): the phase's work leaves the checkout and is kept at its set-aside ref, then the phase is marked
// parked, which records the human action and the `phase_parked` event. Returns what the stop says about the kept
// work, for the block reason.
function parkPhase(root, state, phase, finding) {
  let text = '';
  try {
    // The file the finding is about stays out of the kept commit: a secret must not land in a Git object.
    const separated = separateWork(root, state, phase, 'parked', true, { exclude: finding.file ? [finding.file] : [] });
    if (separated?.kept) {
      phase.keptWork = separated.kept;
      event(root, 'phase_work_kept', { phase: phase.id, ref: separated.kept.ref, commit: separated.kept.commit, staged: separated.kept.staged, moved: separated.kept.moved, left: separated.kept.left, untracked: separated.kept.untracked });
    }
    if (separated) text = separationText(phase.id, separated);
  } catch (error) {
    // The stop still happens: the work stays in the checkout, and the reason says so.
    text = `RIFF could not set the work of ${phase.id} aside (${error.message}); it is still in the checkout.\n`;
  }
  markPhase(root, state, phase, 'parked', finding.decision_reason, 'validation-failure');
  return text;
}

// Returns false when the finding is already a recorded, unresolved observation; otherwise true, or the text of the
// stop when the finding parked its phase.
function parkForFinding(root, finding) {
  let state;
  try { state = readState(root); } catch { return true; }
  // In a batch the finding belongs to the active phase that owns the file, else to the lead phase.
  const actives = activePhases(state);
  const active = actives.find((phase) => finding.file && phase.owns?.length && ownsOverlap(phase.owns, [finding.file])) ?? actives.find((phase) => phase.id === state.activeWave?.phase) ?? actives[0];
  const entry = { ...finding, phase: active?.id ?? null, candidate: null, reviewedAt: now() };
  // The same rule on the same file stays one observation; only a finding already marked resolved reopens.
  const key = JSON.stringify([entry.kind, entry.summary, entry.affected, entry.phase]);
  const known = observationList(state).find((item) => JSON.stringify([item.kind, item.summary, item.affected, item.phase]) === key);
  if (known && known.status !== 'resolved') return false;
  state.securityFindings.push(entry);
  if (active && ['HIGH', 'CRITICAL'].includes(finding.severity)) return parkPhase(root, state, active, finding) || true;
  saveState(root, state);
  return true;
}

function accumulateValidation(root, files) {
  if (!files.length) return;
  let state;
  try { state = readState(root); } catch { return; }
  const needs = new Set(state.validationNeeds ?? []);
  if (files.some((file) => /\.(?:[cm]?[jt]sx?|py|go|rs)$/.test(file))) needs.add('targeted behavior check for changed source');
  if (files.some((file) => /(?:package\.json|tsconfig|pyproject|go\.mod|Cargo\.toml)$/.test(file))) needs.add('targeted configuration or type check');
  state.validationNeeds = [...needs];
  saveState(root, state);
}

// Each finding keeps its file so a batch can attribute it to the phase that owns that file.
function detect(root, files) {
  return files.flatMap((file) => [...scanFile(file), orphanFinding(root, file)].filter(Boolean)
    .map((finding) => ({ ...plainFinding(finding), file: path.relative(root, file).replaceAll(path.sep, '/') })));
}

// A blocking finding still present in a touched file blocks again, even when it is already recorded.
function blockFor(detected, stopped = '') {
  const blocking = detected.find((finding) => ['HIGH', 'CRITICAL'].includes(finding.severity));
  return blocking ? { decision: 'block', reason: `${blocking.summary} ${blocking.what_could_happen} Affected: ${blocking.affected} Fix: ${blocking.recommended_fix} ${blocking.decision_reason}${stopped ? `\n${stopped.trim()}` : ''}` } : null;
}

function postTool(root, payload, files) {
  accumulateValidation(root, files);
  const detected = detect(root, files);
  const stops = [];
  const findings = detected.filter((finding) => {
    const recorded = parkForFinding(root, finding);
    if (typeof recorded === 'string') stops.push(recorded);
    return Boolean(recorded);
  });
  for (const finding of findings) event(root, 'hook_finding', { hook: finding.kind, severity: finding.severity, file: finding.summary });
  const block = blockFor(detected, stops.join(''));
  if (block) return block;
  if (findings.length) return { systemMessage: `RIFF recorded ${findings.length} focused warning(s). Review the changed boundary before issuing a candidate-bound receipt.`, hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: findings.map((finding) => finding.summary).join(' ') } };
  event(root, 'hook_post_tool', { tool: payload.tool_name, files: files.length });
  return {};
}

// The lock stayed busy: scan the touched files without it and record nothing in the state. A HIGH or CRITICAL
// finding still blocks; the pre-commit hook scans the same files again before any commit.
function scanUnlocked(root, payload, files) {
  const detected = detect(root, files);
  event(root, 'hook_post_tool', { tool: payload.tool_name, files: files.length, findings: detected.length, lockBusy: true });
  const block = blockFor(detected);
  if (block) return block;
  if (detected.length) return { systemMessage: `RIFF found ${detected.length} focused warning(s) but could not record them while another command held the state lock. Review the changed boundary before issuing a candidate-bound receipt.`, hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: detected.map((finding) => finding.summary).join(' ') } };
  return {};
}

export function main(root, payload) {
  noteHook(root, payload);
  const files = changedFiles(root, payload);
  // A checkout without RIFF state (a linked worktree) gets no state folder and no lock.
  if (!existsSync(pathsFor(root).riff)) return postTool(root, payload, files);
  try { return withLockWithin(root, LOCK_WAIT_MS, () => postTool(root, payload, files), 100); }
  catch (error) {
    if (!isLockBusy(error)) throw error;
    return scanUnlocked(root, payload, files);
  }
}
