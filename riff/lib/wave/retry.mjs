import { optionRequired } from '../core/cli.mjs';
import { event } from '../core/events.mjs';
import { activePhase, saveState } from '../core/state.mjs';
import { discoveryEnrolled } from '../gates.mjs';

// Takes a phase id; the wave command reads the state and resolves the phase first.
export const takesPhase = true;

export function main({ root, state, options, id, phase }) {
  activePhase(state, phase);
  const reason = optionRequired(options, 'reason');
  // The phase's own failed validation: in a batch, or after a resume, another phase may have validated since.
  const failed = phase.validation ?? (state.lastValidation?.phase === id ? state.lastValidation : null);
  if (failed?.status !== 'fail') throw new Error('wave retry requires a recorded failed validation for this phase');
  if ((phase.attempts ?? 0) >= 1) throw new Error('the single targeted correction has already been used; park the phase');
  phase.attempts = 1;
  if (discoveryEnrolled(root, state)) phase.retryCandidate = failed.candidate;
  saveState(root, state);
  event(root, 'targeted_retry', { phase: id, reason });
  process.stdout.write(`Recorded the one targeted correction for ${id}.\n`);
}
