import { clip, optionRequired } from '../core/cli.mjs';
import { event } from '../core/events.mjs';
import { activePhase, addDecision, saveState } from '../core/state.mjs';

// Takes a phase id; the wave command reads the state and resolves the phase first.
export const takesPhase = true;

export const usage = { wave: [
    "riff wave decision phase-1 --note \"Kept the verbatim quote; redaction happens at display\" [--type functional|security|contract]",
  ] };

export function main({ root, state, options, id, phase }) {
  activePhase(state, phase);
  const note = String(optionRequired(options, 'note')).trim();
  if (note.length < 10) throw new Error('--note must explain the decision and why (at least 10 characters)');
  const type = options.type ?? null;
  if (type !== null && !['functional', 'security', 'contract'].includes(type)) throw new Error('--type must be functional, security or contract');
  addDecision(phase, { note, type });
  saveState(root, state);
  event(root, 'phase_decision', { phase: id, type, note: clip(note, 200) });
  process.stdout.write(`Decision recorded for ${id}; every later review of this phase receives it.\n`);
}
