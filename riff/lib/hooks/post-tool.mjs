import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { now } from '../core/cli.mjs';
import { event } from '../core/events.mjs';
import { activePhases, readState, saveState, setActiveWave } from '../core/state.mjs';
import { observationList } from '../dashboard.mjs';
import { ownsOverlap } from '../phase-selection.mjs';
import { orphanFinding, plainFinding, scanFile } from '../safety.mjs';

// Runs under the state lock when the checkout has RIFF state.
export const locked = true;

// Only the files this tool call named. Bash calls name none; the pre-commit hook scans what they staged.
function changedFiles(root, payload) {
  const files = new Set();
  const input = payload?.tool_input ?? {};
  for (const key of ['file_path', 'notebook_path', 'path']) if (typeof input[key] === 'string' && input[key].trim()) files.add(input[key].trim());
  const patch = [input.command, input.input, input.patch].filter((value) => typeof value === 'string').join('\n');
  for (const match of patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm)) files.add((match[1] ?? match[2]).trim());
  return [...files].map((file) => path.resolve(root, file)).filter((file) => file.startsWith(`${root}${path.sep}`) && existsSync(file) && statSync(file).isFile());
}

// Returns false when the finding is already a recorded, unresolved observation.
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
  if (active && ['HIGH', 'CRITICAL'].includes(finding.severity)) {
    active.status = 'parked';
    active.reason = finding.decision_reason;
    active.blockerKind = 'validation-failure';
    setActiveWave(state, state.activeWave?.phase);
    state.humanAction = { phase: active.id, status: 'parked', kind: 'validation-failure', reason: finding.decision_reason };
  }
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

function postTool(root, payload) {
  const files = changedFiles(root, payload);
  accumulateValidation(root, files);
  // Each finding keeps its file so a batch can attribute it to the phase that owns that file.
  const detected = files.flatMap((file) => [...scanFile(file), orphanFinding(root, file)].filter(Boolean)
    .map((finding) => ({ ...plainFinding(finding), file: path.relative(root, file).replaceAll(path.sep, '/') })));
  const findings = detected.filter((finding) => parkForFinding(root, finding));
  for (const finding of findings) event(root, 'hook_finding', { hook: finding.kind, severity: finding.severity, file: finding.summary });
  // A blocking finding still present in a touched file blocks again, even when it is already recorded.
  const blocking = detected.find((finding) => ['HIGH', 'CRITICAL'].includes(finding.severity));
  if (blocking) return { decision: 'block', reason: `${blocking.summary} ${blocking.what_could_happen} Affected: ${blocking.affected} Fix: ${blocking.recommended_fix} ${blocking.decision_reason}` };
  if (findings.length) return { systemMessage: `RIFF recorded ${findings.length} focused warning(s). Review the changed boundary before issuing a candidate-bound receipt.`, hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: findings.map((finding) => finding.summary).join(' ') } };
  event(root, 'hook_post_tool', { tool: payload.tool_name, files: files.length });
  return {};
}

export const main = postTool;
