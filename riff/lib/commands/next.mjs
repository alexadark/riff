import { fail, parseOptions } from '../core/cli.mjs';
import { gitRoot } from '../core/git.mjs';
import { nextAction } from '../pilot/index.mjs';

export const usage = [
  'riff next [--json]   (the one next action of the run; writes nothing)',
];

// Prints the one next action of the run. It reads the state, the roadmap, the run contract and Git, and writes
// nothing: the command the action names does the writing. See riff/references/pilot.md.
export function main(tokens) {
  try {
    const action = nextAction(gitRoot());
    if (parseOptions(tokens).json) { process.stdout.write(`${JSON.stringify(action, null, 2)}\n`); return; }
    const command = action.command ? `  riff ${action.command.map((arg) => (/^[\w./:=@%+,-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`)).join(' ')}\n` : '';
    process.stdout.write(`${action.action}${action.phase ? ` ${action.phase}` : ''}: ${action.reason}\n${command}`);
  } catch (error) { fail(error.message); }
}
