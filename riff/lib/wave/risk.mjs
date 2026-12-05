import { clip, now, optionRequired } from '../core/cli.mjs';
import { event } from '../core/events.mjs';
import { candidateTree } from '../core/git.mjs';
import { saveState } from '../core/state.mjs';
import { observationList, reviewObservation } from '../dashboard.mjs';
import { parseSeverity } from '../review/output.mjs';

// Takes a phase id; the wave command reads the state and resolves the phase first.
export const takesPhase = true;

export const usage = { wave: [
    "riff wave risk phase-1 --kind crash-window|runtime-unverified|edge-case --severity MEDIUM --summary \"...\" --note \"why it stays open\" [--finding \"review finding title\"]",
  ] };

export const RESIDUAL_RISK_KINDS = new Set(['crash-window', 'runtime-unverified', 'edge-case']);

// A finding not worth another round (a crash window between two writes, runtime behavior a read-only
// reviewer cannot observe, a rare edge case outside the criteria) goes to the human as a known residual
// risk. It can be recorded from the first round.
export function recordResidualRisk(root, state, phase, options) {
  if (!['active', 'parked'].includes(phase.status)) throw new Error(`phase ${phase.id} must be active or parked to record a residual risk`);
  const kind = optionRequired(options, 'kind');
  if (!RESIDUAL_RISK_KINDS.has(kind)) throw new Error(`--kind must be ${[...RESIDUAL_RISK_KINDS].join(' or ')}`);
  const severity = parseSeverity(options.severity ?? 'MEDIUM');
  const summary = String(optionRequired(options, 'summary')).trim();
  const note = String(optionRequired(options, 'note')).trim();
  const finding = { kind: 'residual_risk', residual: kind, severity, summary, finding: options.finding ? String(options.finding).trim() : null, what_could_happen: options.what_could_happen ?? null, affected: options.affected ?? null, phase: phase.id, candidate: candidateTree(root), reviewedAt: now() };
  state.securityFindings.push(finding);
  const observation = observationList(state).find((entry) => entry.kind === 'residual_risk' && entry.summary === summary && entry.phase === phase.id);
  reviewObservation(state, { id: observation.id, revision: observation.revision, status: 'expert_review', note: `Known residual risk (${kind}) for a human decision: ${note}` });
  saveState(root, state);
  event(root, 'residual_risk', { phase: phase.id, kind, severity, summary: clip(summary, 200) });
  process.stdout.write(`Residual risk recorded for ${phase.id} and listed for the human; later reviews will not report it again unless the candidate makes it worse.\n`);
}

export function main({ root, state, options, phase }) {
  recordResidualRisk(root, state, phase, options);
}
