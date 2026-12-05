import { executable } from '../core/cli.mjs';

export const order = 110;

export function check(context) {
  const { add } = context;
  for (const name of ['git', 'node', 'bun']) add(executable(name) ? 'ok' : 'error', `executable ${name}`, executable(name) ? 'available' : 'missing');
}
