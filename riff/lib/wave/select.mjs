import { selectPhase, TERMINAL_PHASE_STATES } from '../core/state.mjs';
import { selectParallelBatch } from '../phase-selection.mjs';

// Reads only: runs without the state lock when named explicitly.
export const unlocked = true;

export const usage = [
  "riff wave select --parallel",
];

export function main({ state, options }) {
  if (options.parallel === true) {
    process.stdout.write(`${JSON.stringify(selectParallelBatch(state.phases), null, 2)}\n`);
    return;
  }
  const requested = options._[0];
  const phase = selectPhase(state, requested);
  if (!phase) {
    const unfinished = state.phases.filter((item) => !TERMINAL_PHASE_STATES.has(item.status));
    process.stdout.write(unfinished.length ? 'No phase is ready. RIFF will follow dependencies automatically; inspect only recorded hard blockers.\n' : 'Roadmap complete.\n');
    return;
  }
  process.stdout.write(`${JSON.stringify(phase, null, 2)}\n`);
}
