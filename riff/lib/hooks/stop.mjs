import { event } from '../core/events.mjs';
import { pathsFor, readJson } from '../core/paths.mjs';

export function main(root) {
  const state = readJson(pathsFor(root).state, false);
  event(root, 'hook_stop', { action_required: Boolean(state?.humanAction) });
  if (state?.humanAction) return { systemMessage: `RIFF needs you: ${state.humanAction.reason}` };
}
