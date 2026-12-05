import { existsSync, readFileSync } from 'node:fs';
import { fail, listModules } from '../core/cli.mjs';
import { skipEventsWithoutState } from '../core/events.mjs';
import { gitRoot } from '../core/git.mjs';
import { withLock } from '../core/lock.mjs';
import { pathsFor } from '../core/paths.mjs';

const HOOKS = new URL('../hooks/', import.meta.url);

// Each event the hosts and Git call is one file in riff/lib/hooks, found by listing the folder. Only the
// invoked event is loaded: hooks run on every tool call and have time limits.
async function loadHook(name) {
  return typeof name === 'string' && listModules(HOOKS).includes(name) ? import(new URL(`${name}.mjs`, HOOKS)) : null;
}

// A raw hook (Git) reads no JSON payload and writes its own output; every other one answers with JSON.
function cmdHook(tokens, hook) {
  const name = tokens[0];
  const root = gitRoot();
  if (hook?.raw) { hook.main(root, tokens); return; }
  let payload = {};
  try { payload = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { fail('hook received malformed JSON payload'); }
  try {
    if (!hook) throw new Error(`unknown hook ${name}`);
    const output = hook.main(root, payload) ?? {};
    process.stdout.write(`${JSON.stringify(output)}\n`);
  } catch (error) { fail(`hook ${name}: ${error.message}`); }
}

export async function main(tokens) {
  const hook = await loadHook(tokens[0]);
  try {
    // Session hooks also run in linked worktrees without RIFF state; they must not create a state folder there.
    const root = gitRoot();
    skipEventsWithoutState();
    if (hook?.locked && existsSync(pathsFor(root).riff)) withLock(root, () => cmdHook(tokens, hook)); else cmdHook(tokens, hook);
  } catch (error) { fail(error.message); }
}
