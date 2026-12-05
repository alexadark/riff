import { optionRequired } from '../core/cli.mjs';
import { receiptFor } from '../core/evidence.mjs';
import { activePhase, markPhase } from '../core/state.mjs';
import { failedRounds } from '../review/rounds.mjs';

// Takes a phase id; the wave command reads the state and resolves the phase first.
export const takesPhase = true;

export const usage = { wave: [
    "riff wave park phase-1 --kind validation-failure --reason \"Formal retry failed\"",
  ] };

export const LOOP_STOP_KINDS = new Set(['credentials-or-access', 'third-party-verification', 'destructive-target', 'validation-failure']);

export function phaseFailedValidation(state, phase) {
  // The phase's own record wins: another phase validating later replaces only state.lastValidation.
  if ((phase.validation?.phase ?? phase.id) === phase.id && phase.validation?.status === 'fail') return phase.validation;
  if (state.lastValidation?.phase === phase.id && state.lastValidation?.status === 'fail') return state.lastValidation;
  return null;
}

export function loopStopKind(root, state, phase, options) {
  const kind = String(options.kind ?? '');
  if (!LOOP_STOP_KINDS.has(kind)) {
    throw new Error(`loop mode may stop only with --kind ${[...LOOP_STOP_KINDS].join(', ')}`);
  }
  if (kind === 'validation-failure') {
    const validationFailed = Boolean(phaseFailedValidation(state, phase));
    const reviewFailed = ['functional', 'security'].some((type) => receiptFor(root, phase, type)?.status === 'fail' || failedRounds(phase, type) > 0);
    if (!validationFailed && !reviewFailed) throw new Error('validation-failure requires a recorded failed validation or review for this phase');
  }
  return kind;
}

// Park, block and await stop the active phase the same way; only the status differs.
export function stopPhase({ root, state, options, autonomy, id, phase }, status) {
  activePhase(state, phase);
  const blockerKind = autonomy === 'loop' ? loopStopKind(root, state, phase, options) : options.kind ?? null;
  markPhase(root, state, phase, status, optionRequired(options, 'reason'), blockerKind);
  process.stdout.write(`${id} is ${status}.\n`);
}

export function main(context) {
  stopPhase(context, 'parked');
}
