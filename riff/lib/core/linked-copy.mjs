import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Imports Node's own modules only: the entry point loads this file before it knows which RIFF copy runs the command.
const OWN_COPY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// The CLI of the RIFF copy the project around `start` links to, when it isn't the running one. It walks up to
// the Git root by itself: hooks call the CLI on every tool call and a Git call would slow them down.
export function linkedCli(start = process.cwd()) {
  for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
    let target = null;
    try { target = realpathSync(path.join(dir, '.riff-cli')); } catch { /* no link here */ }
    if (target) return target !== realpathSync(OWN_COPY) && existsSync(path.join(target, 'bin', 'riff.mjs')) ? path.join(target, 'bin', 'riff.mjs') : null;
    if (existsSync(path.join(dir, '.git')) || path.dirname(dir) === dir) return null;
  }
}
