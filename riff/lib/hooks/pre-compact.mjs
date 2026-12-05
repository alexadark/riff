import { now } from '../core/cli.mjs';
import { event } from '../core/events.mjs';
import { pathsFor, readJson } from '../core/paths.mjs';
import { saveState } from '../core/state.mjs';
import { callerOf, touchRun } from '../run.mjs';

// Runs under the state lock when the checkout has RIFF state.
export const locked = true;

export function main(root, payload) {
  const state = readJson(pathsFor(root).state, false);
  // A sign of life of the session, applied under the lock this hook already holds.
  const touched = state ? touchRun(root, state, callerOf(null, { payload }), { claim: true }) : null;
  if (state?.activeWave) state.activeWave.checkpointAt = now();
  if (state?.activeWave || touched) saveState(root, state);
  event(root, 'hook_checkpoint', { trigger: payload.trigger, phase: state?.activeWave?.phase ?? null });
}
