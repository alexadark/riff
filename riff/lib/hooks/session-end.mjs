import { event } from '../core/events.mjs';
import { noteHook } from '../run.mjs';

// The end of the driver's session clears its heartbeat, so the next session takes the run over at once.
export function main(root, payload) {
  noteHook(root, payload, { release: true });
  event(root, 'hook_session_end');
}
