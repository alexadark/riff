import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Imports Node's own modules only: the entry point loads this file before it knows which RIFF copy runs the command.
const OWN_COPY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Set once a command has been handed to another copy, so the copy that receives it runs it instead of handing it on.
const HANDED_OVER = Symbol.for('riff.linked-copy.handed-over');
const PROJECT_OPTION = '--project-root';

// The real folder the framework link of the project around `start` points at, or null when the walk reaches the
// Git root (or the file system root) without one. It walks up by itself: hooks call the CLI on every tool call
// and a Git call would slow them down.
function linkTarget(start) {
  for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
    try { return realpathSync(path.join(dir, '.riff-cli')); } catch { /* no link here */ }
    if (existsSync(path.join(dir, '.git')) || path.dirname(dir) === dir) return null;
  }
}

// The project a command names explicitly: the value of its one --project-root option, resolved against `cwd`.
// A command given the option several times (metrics reads several projects) names no single target.
function explicitProject(tokens, cwd) {
  const values = tokens.flatMap((token, index) => (token === PROJECT_OPTION && tokens[index + 1] && !tokens[index + 1].startsWith('--') ? [tokens[index + 1]] : []));
  return values.length === 1 ? path.resolve(cwd, values[0]) : null;
}

// The CLI of the RIFF copy the command's project links to, when it isn't the running one. The project is the one
// --project-root names when that project has a framework link, else the one around the working directory.
export function linkedCli(tokens = [], cwd = process.cwd()) {
  if (globalThis[HANDED_OVER]) return null;
  const explicit = explicitProject(tokens, cwd);
  const target = (explicit && linkTarget(explicit)) ?? linkTarget(cwd);
  if (!target || target === realpathSync(OWN_COPY) || !existsSync(path.join(target, 'bin', 'riff.mjs'))) return null;
  globalThis[HANDED_OVER] = true;
  return path.join(target, 'bin', 'riff.mjs');
}
