import { baseline } from '../core/git.mjs';
import { markPhase, selectPhase } from '../core/state.mjs';
import { discoveryGate } from '../gates.mjs';
import { ensureRun } from '../run.mjs';
import { assertAccessesForActivation } from '../run-contract.mjs';
import { checkoutRecord } from './park.mjs';

// Takes a phase id; the wave command reads the state and resolves the phase first.
export const takesPhase = true;

export const usage = { wave: [
    "riff wave activate phase-1",
  ] };

export function main({ root, state, id }) {
  const selected = selectPhase(state, id);
  // A phase held back by an open or failed deferred check isn't selectable, by name either.
  if (selected.deferredBlockedBy?.length) throw new Error(`${id} waits for the deferred check ${selected.deferredBlockedBy.join(', ')}; see riff deferred list`);
  discoveryGate(root, state);
  assertAccessesForActivation(root, state, id);
  selected.baseCommit ??= baseline(root);
  // What is in the checkout already isn't the phase's work: a stop leaves it in place (park.mjs, separateWork).
  selected.checkoutAtStart = checkoutRecord(root);
  ensureRun(root, state);
  markPhase(root, state, selected, 'active');
  process.stdout.write(`Activated ${id}.\n`);
}
