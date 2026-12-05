import { hasRunContract, readRunContract, RUN_CONTRACT_FILE } from '../run-contract.mjs';

export const order = 45;

// Says whether the project has a run contract and whether it is valid. A project without one keeps working.
export function check({ root, add }) {
  if (!hasRunContract(root)) { add('ok', 'run contract', `this project has no run contract (${RUN_CONTRACT_FILE}); riff preflight has nothing to test`); return; }
  try {
    const contract = readRunContract(root);
    add('ok', 'run contract', `${contract.accesses.length} access(es), ${contract.human_gestures.length} human gesture(s)`);
  } catch (error) { add('error', 'run contract', error.message); }
}
