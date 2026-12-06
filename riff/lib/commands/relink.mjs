import path from 'node:path';
import { fail, parseOptions, run } from '../core/cli.mjs';
import { PLUGIN_ROOT } from '../core/paths.mjs';
import { applyPlan, formatPlan, isRiffProject, machineSteps, relinkPlan } from '../install/relink.mjs';

export const usage = [
  "riff relink [PROJECT...] --dry-run|--apply   (move projects to an installed RIFF and the name riff; refused while a phase is active)",
  "riff relink --machine --dry-run   (print the renames left to do on this machine; runs nothing)",
];

const OPTIONS = ['--dry-run', '--apply', '--machine'];

// Any other option, --help included, prints the usage and changes nothing.
async function cmdRelink(tokens) {
  if (tokens.some((token) => token.startsWith('-') && !OPTIONS.includes(token))) fail(`usage: ${usage.join('\n       ')}`);
  const options = parseOptions(tokens);
  if (options.machine) {
    if (options.dry_run !== true || options.apply) fail('riff relink --machine only prints the steps: run it with --dry-run and carry them out by hand');
    process.stdout.write(`${machineSteps(PLUGIN_ROOT).join('\n')}\n`);
    return;
  }
  if (Boolean(options.dry_run) === Boolean(options.apply)) fail('choose --dry-run to list the changes or --apply to make them');
  const projects = options._.length ? options._ : [process.cwd()];
  let refused = 0;
  for (const project of projects) {
    let root;
    try { root = path.resolve(run('git', ['rev-parse', '--show-toplevel'], { cwd: path.resolve(project) })); }
    catch { process.stdout.write(`${path.resolve(project)}: not a Git project; left untouched\n`); continue; }
    if (!isRiffProject(root)) { process.stdout.write(`${root}: no installation of this RIFF; left untouched\n`); continue; }
    try {
      const plan = await relinkPlan(root);
      process.stdout.write(`${formatPlan(plan).join('\n')}\n`);
      if (options.dry_run) {
        if (plan.busy && plan.actions.length) process.stdout.write(`  --apply would be refused now: ${plan.busy}\n`);
        continue;
      }
      const backup = applyPlan(plan);
      if (backup) process.stdout.write(`  done; backup in ${backup}\n`);
    } catch (error) {
      refused += 1;
      process.stderr.write(`RIFF: ${root}: ${error.message}\n`);
    }
  }
  if (options.dry_run) process.stdout.write('Dry run: nothing was changed.\n');
  if (refused) process.exitCode = 1;
}

export const main = cmdRelink;
