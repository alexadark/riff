import { stopPhase } from './park.mjs';

// Takes a phase id; the wave command reads the state and resolves the phase first.
export const takesPhase = true;

export function main(context) {
  stopPhase(context, 'awaiting_human');
}
