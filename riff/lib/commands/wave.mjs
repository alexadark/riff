import { fail, listModules, parseOptions } from '../core/cli.mjs';
import { autonomyMode } from '../core/config.mjs';
import { gitRoot } from '../core/git.mjs';
import { withLockWithin } from '../core/lock.mjs';
import { phaseById, readState } from '../core/state.mjs';

const WAVE = new URL('../wave/', import.meta.url);

export const usage = [
  'riff wave [select|resume|sync|activate|context|checkpoint|validate|review|decision|risk|retry|park|block|await|complete] ...',
];

// Each wave subcommand is one file in riff/lib/wave, found by listing the folder.
async function loadSubcommand(name) {
  return listModules(WAVE).includes(name) ? import(new URL(`${name}.mjs`, WAVE)) : null;
}

// Reads the state for the subcommand and, when it takes one, resolves its phase first.
function cmdWave(tokens, subcommand) {
  const root = gitRoot();
  const action = tokens[0] ?? 'select';
  const options = parseOptions(tokens.slice(1));
  let state;
  try { state = readState(root); } catch (error) { fail(`${error.message}; run riff init`); }
  try {
    const autonomy = autonomyMode(root);
    if (subcommand && !subcommand.takesPhase) { subcommand.main({ root, state, options, autonomy }); return; }
    const id = options._[0];
    if (!id) throw new Error(`riff wave ${action} requires a phase id`);
    const phase = phaseById(state, id);
    if (!subcommand) throw new Error(`unknown wave action: ${action}`);
    subcommand.main({ root, state, options, autonomy, id, phase });
  } catch (error) { fail(error.message); }
}

// A wave command waits this long for a short state write of another process (a background review that ends, a
// sign of life) before it reports that RIFF is busy. A long holder, such as a validation, still refuses it.
const LOCK_WAIT_MS = 5_000;

// A subcommand named explicitly may parse its own arguments (standalone) or skip the state lock (unlocked);
// every other call, the default select included, runs under the lock.
export async function main(tokens) {
  const named = tokens[0] !== undefined;
  const subcommand = await loadSubcommand(tokens[0] ?? 'select');
  try {
    if (named && subcommand?.standalone) subcommand.main(tokens.slice(1));
    else if (named && subcommand?.unlocked) cmdWave(tokens, subcommand);
    else withLockWithin(gitRoot(), LOCK_WAIT_MS, () => cmdWave(tokens, subcommand));
  } catch (error) { fail(error.message); }
}
