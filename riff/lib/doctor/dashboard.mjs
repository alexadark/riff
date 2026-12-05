import { dashboardData } from '../dashboard.mjs';

export const order = 140;

export function check(context) {
  const { root, add } = context;
  try { dashboardData(root); add('ok', 'dashboard state', 'readable'); }
  catch (error) { add('error', 'dashboard state', error.message); }
}
