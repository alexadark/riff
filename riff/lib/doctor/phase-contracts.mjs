import { TERMINAL_PHASE_STATES } from '../core/state.mjs';

export const order = 30;

export function check(context) {
  const { state, add } = context;
  const unspecified = (state?.phases ?? []).filter((phase) => !TERMINAL_PHASE_STATES.has(phase.status) && (!phase.done_when?.length || !phase.verify?.length)).map((phase) => phase.id);
  if (unspecified.length) add('warn', 'phase contracts', `${unspecified.join(', ')} lack done_when or verify in ROADMAP.yaml; the agent will infer them from outcome and demo`);
}
