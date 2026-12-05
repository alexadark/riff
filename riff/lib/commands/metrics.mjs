import path from 'node:path';
import { fail } from '../core/cli.mjs';
import { gitRoot } from '../core/git.mjs';
import { collectMetrics, formatText, parseBound } from '../metrics.mjs';

export const usage = { lifecycle: [
    "riff metrics [--project-root PATH]... [--since DATE] [--until DATE] [--json]",
  ] };

// --project-root may repeat, so the shared option parser (one value per key) isn't used here.
function parseArguments(tokens) {
  const options = { roots: [], since: null, until: null, json: false };
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === '--json') { options.json = true; continue; }
    if (!['--project-root', '--since', '--until'].includes(token)) throw new Error(`unknown argument ${token}; use riff metrics [--project-root PATH]... [--since DATE] [--until DATE] [--json]`);
    const value = tokens[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`${token} needs a value`);
    index += 1;
    if (token === '--project-root') options.roots.push(value);
    else options[token.slice(2)] = value;
  }
  return options;
}

// Reads the event logs and review artifacts; takes no lock and writes nothing.
export function main(tokens) {
  try {
    const options = parseArguments(tokens);
    const since = parseBound(options.since);
    const until = parseBound(options.until, true);
    const projects = options.roots.length
      ? options.roots.map((root) => ({ root: path.resolve(root), label: root }))
      : [{ root: gitRoot(), label: gitRoot() }];
    const result = collectMetrics(projects, { since, until });
    if (options.json) process.stdout.write(`${JSON.stringify({ period: { since: options.since, until: options.until }, ...result }, null, 2)}\n`);
    else process.stdout.write(formatText(result, { since: options.since, until: options.until }));
  } catch (error) { fail(error.message); }
}
