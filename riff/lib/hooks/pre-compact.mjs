import { now } from '../core/cli.mjs';
import { event } from '../core/events.mjs';
import { pathsFor, readJson } from '../core/paths.mjs';
import { saveState } from '../core/state.mjs';

// Runs under the state lock when the checkout has RIFF state.
export const locked = true;

export function main(root, payload) {
  const state = readJson(pathsFor(root).state, false);
  if (state?.activeWave) { state.activeWave.checkpointAt = now(); saveState(root, state); }
  event(root, 'hook_checkpoint', { trigger: payload.trigger, phase: state?.activeWave?.phase ?? null });
}
