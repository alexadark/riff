import { readJson } from '../core/paths.mjs';
import { validateState } from '../core/state.mjs';

export const order = 20;

export function check(context) {
  const { files, add } = context;
  try { const state = context.state = readJson(files.state); validateState(state); add('ok', 'state', `${state.phases.length} phases`); }
  catch (error) { add('error', 'state', error.message); }
}
