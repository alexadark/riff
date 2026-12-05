import { reviewerAvailability } from '../review/chain.mjs';

export const order = 150;

export function check(context) {
  const { config, add } = context;
  for (const reviewer of reviewerAvailability(config)) add(reviewer.ok ? 'ok' : 'warn', `reviewer ${reviewer.via}`, reviewer.ok ? reviewer.detail : `${reviewer.detail}; riff review run will skip it`);
}
