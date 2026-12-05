import { budgetError, budgetStatus, reviewerAvailability, reviewerConfig } from '../review/chain.mjs';
import { openRunQuietly } from '../run.mjs';

export const order = 150;

export function check(context) {
  const { config, add, root } = context;
  for (const reviewer of reviewerAvailability(config)) add(reviewer.ok ? 'ok' : 'warn', `reviewer ${reviewer.via}`, reviewer.ok ? reviewer.detail : `${reviewer.detail}; riff review run will skip it`);
  // What is left of each reviewer budget, in the open run or since its date.
  const settings = reviewerConfig(config);
  const run = openRunQuietly(root);
  for (const [profile, budget] of Object.entries(settings.budget)) {
    const name = `reviewer budget ${profile}`;
    const error = budgetError(budget);
    if (error) { add('warn', name, `${error}; the budget is ignored`); continue; }
    const left = budgetStatus(root, settings, profile, run);
    if (!left) { add('ok', name, `${budget.max} of ${budget.max} per run, no run open`); continue; }
    const scope = budget.per === 'run' ? `in run ${left.run}` : `since ${budget.since}`;
    add(left.left > 0 ? 'ok' : 'warn', name, `${left.left} of ${left.max} left ${scope}${left.left > 0 ? '' : '; riff review run skips it'}`);
  }
}
