import { event } from '../core/events.mjs';

export function main(root) {
  event(root, 'hook_session_end');
}
