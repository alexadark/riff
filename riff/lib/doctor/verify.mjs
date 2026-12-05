import { TERMINAL_PHASE_STATES } from '../core/state.mjs';
import { readGuardrails, unreadableBaseline } from '../guardrails.mjs';
import { classifyVerifyLines } from '../verify-commands.mjs';

export const order = 35;

// Counts the verify lines of open phases that RIFF can't run itself, and the guardrails whose red state
// can't be told apart from a new failure.
export function check(context) {
  const { root, state, add } = context;
  const open = (state?.phases ?? []).filter((phase) => !TERMINAL_PHASE_STATES.has(phase.status) && phase.verify?.length);
  if (open.length) {
    let total = 0;
    const left = [];
    for (const phase of open) {
      const agent = classifyVerifyLines(root, phase.verify).filter((entry) => !entry.argv).length;
      total += phase.verify.length;
      if (agent) left.push({ id: phase.id, agent });
    }
    const count = left.reduce((sum, item) => sum + item.agent, 0);
    add('ok', 'verify lines', count
      ? `${count} of ${total} are not commands and are handed to the agent (${left.map((item) => `${item.id}: ${item.agent}`).join(', ')}); the others are run by wave validate --run`
      : `all ${total} are commands that wave validate --run runs`);
  }
  try {
    const unreadable = (readGuardrails(root) ?? []).filter(unreadableBaseline).map((entry) => entry.name);
    if (unreadable.length) add('warn', 'guardrails unreadable', `${unreadable.join(', ')} red when recorded with no readable finding; each fails every validation until it passes. Fix it, or record a command whose output names its findings`);
  } catch { /* the guardrails check reports an unreadable file */ }
}
