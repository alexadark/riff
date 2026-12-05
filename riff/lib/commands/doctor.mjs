import { listModules, parseOptions } from '../core/cli.mjs';
import { gitRoot } from '../core/git.mjs';
import { pathsFor } from '../core/paths.mjs';

const FOLDERS = [new URL('../doctor/', import.meta.url), new URL('../hosts/doctor/', import.meta.url)];

export const usage = [
  "riff doctor [--record-hooks-approved]",
];

// Each doctor check is a file in riff/lib/doctor or riff/lib/hosts/doctor, found by listing the folders and run
// in the order it declares; a check without an order runs last. Checks share what earlier ones read.
async function doctorChecks() {
  const checks = [];
  for (const folder of FOLDERS) {
    for (const name of listModules(folder)) {
      const module = await import(new URL(`${name}.mjs`, folder));
      for (const entry of module.checks ?? [{ order: module.order, check: module.check }]) checks.push({ name, ...entry });
    }
  }
  return checks.sort((left, right) => (left.order ?? Infinity) - (right.order ?? Infinity) || left.name.localeCompare(right.name));
}

async function doctor(root, recordApproval = false) {
  const results = [];
  const add = (status, name, detail) => results.push({ status, name, detail });
  const context = { root, files: pathsFor(root), recordApproval, config: null, state: null, hooks: null, add };
  for (const entry of await doctorChecks()) entry.check(context);
  return results;
}

async function cmdDoctor(tokens) {
  const options = parseOptions(tokens);
  const root = gitRoot();
  const results = await doctor(root, Boolean(options.record_hooks_approved));
  for (const result of results) process.stdout.write(`${result.status.toUpperCase().padEnd(5)} ${result.name}: ${result.detail}\n`);
  const errors = results.filter((item) => item.status === 'error').length;
  const warnings = results.filter((item) => item.status === 'warn').length;
  process.stdout.write(`\n${errors} error(s), ${warnings} warning(s).\n`);
  process.exitCode = errors ? 1 : 0;
}

export const main = cmdDoctor;
