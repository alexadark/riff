import { GUARDRAILS_FILE, readGuardrails } from '../guardrails.mjs';

export const order = 160;

export function check(context) {
  const { root, add } = context;
  try {
    const guardrails = readGuardrails(root);
    if (!guardrails?.length) add('warn', 'guardrails', `none recorded; wave validate runs only the phase's command. Run riff guardrails record to keep the project's lint, type and test commands in ${GUARDRAILS_FILE}`);
    else add('ok', 'guardrails', `${guardrails.map((entry) => `${entry.name}${entry.baseline ? ' (already red when recorded)' : ''}`).join(', ')} run on every wave validate --run`);
  } catch (error) { add('error', 'guardrails', error.message); }
}
