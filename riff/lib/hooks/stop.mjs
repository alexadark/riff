import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { listModules } from '../core/cli.mjs';
import { autonomyMode } from '../core/config.mjs';
import { event } from '../core/events.mjs';
import { isLockBusy, withLockWithin } from '../core/lock.mjs';
import { pathsFor, readJson, writeJson } from '../core/paths.mjs';
import { readState } from '../core/state.mjs';
import { nextAction } from '../pilot/index.mjs';
import { callerOf, currentRun, driverAlive, noteHook } from '../run.mjs';

// The turn end of a host session. It keeps the handoff message for a recorded human action, and while a run is
// open and the pilot has an action left, it tells the agent to continue with that action. The rule lives here;
// each host module in riff/lib/hosts/hooks reads the host's input (`turnEnd.read`) and writes its decision
// (`turnEnd.hold`). A payload no host module recognizes is never held.

const HOSTS = await Promise.all(listModules(new URL('../hosts/hooks/', import.meta.url)).map((name) => import(new URL(`../hosts/hooks/${name}.mjs`, import.meta.url))));

// The pilot's actions after which the agent may stop.
const FINAL_ACTIONS = new Set(['final-report', 'stop']);
// Refusals in a row, with no new RIFF event in between, after which the turn may end (risk R-003).
export const STALL_LIMIT = 3;
// The lock is taken only for the hook's own small write; past this wait the turn ends without holding.
const LOCK_WAIT_MS = 1_000;

// The message that holds the turn, or null when the turn may end. A `wait` (a detached validation or review is still
// running) never tells the agent to start anything: it may already be waiting for that job in the background.
export function decideTurnEnd({ run, guided, subagent, action }) {
  if (!run || guided || subagent || !action || FINAL_ACTIONS.has(action.action)) return null;
  if (action.action === 'wait') return `RIFF run ${run.id} isn't finished: ${action.reason} If you are already waiting for it, keep waiting; otherwise wait with riff ${action.command.join(' ')}. Don't start it again. Then carry on with riff next --json.`;
  const target = action.phase ? ` for ${action.phase}` : '';
  const command = action.command ? `: run riff ${action.command.join(' ')}` : ', which has no command to run';
  return `RIFF run ${run.id} isn't finished. The next action is ${action.action}${target}${command}. See riff next --json for the details, then carry on.`;
}

// Whether this session drives the run: the recorded driver's session, alive and recently active. While no live
// driver is recorded, the session that ends its turn is the one that drives, as before; a payload without a session
// can't be told apart from the driver and is held too.
function drivesRun(run, payload) {
  if (!driverAlive(run.driver, run.heartbeat_at)) return true;
  const caller = callerOf(run.driver, { payload });
  return !caller.session || caller.session === run.driver.session;
}

// True when the events log holds a RIFF event after `offset`: anything a command wrote, not a hook's own notes.
function newRiffEvent(file, offset) {
  let size;
  try { size = statSync(file).size; } catch { return false; }
  if (!(offset >= 0) || offset > size) return true;
  if (size === offset) return false;
  const buffer = Buffer.alloc(size - offset);
  const descriptor = openSync(file, 'r');
  try { readSync(descriptor, buffer, 0, buffer.length, offset); } finally { closeSync(descriptor); }
  return buffer.toString('utf8').split('\n').filter(Boolean).some((line) => {
    try { const { type } = JSON.parse(line); return typeof type === 'string' && !type.startsWith('hook_') && type !== 'run_stalled'; }
    catch { return true; }
  });
}

const eventsSize = (file) => { try { return statSync(file).size; } catch { return 0; } };

// Counts one more refusal under the lock (state key `stop_hook`, added lazily) and says whether to hold.
// Past the limit it records `run_stalled` and restarts the count. Nothing else in the state is written.
function countRefusal(root, run, action) {
  const files = pathsFor(root);
  return withLockWithin(root, LOCK_WAIT_MS, () => {
    const state = readState(root);
    const previous = state.stop_hook ?? {};
    const fresh = previous.run !== run.id || newRiffEvent(files.events, previous.events_offset);
    const refusals = fresh ? 0 : Number(previous.refusals) || 0;
    const hold = refusals < STALL_LIMIT;
    if (!hold) event(root, 'run_stalled', { id: run.id, last_action: action.action, phase: action.phase ?? null });
    state.stop_hook = { run: run.id, refusals: hold ? refusals + 1 : 0, events_offset: eventsSize(files.events) };
    writeJson(files.state, state);
    return hold;
  });
}

export function main(root, payload) {
  const state = readJson(pathsFor(root).state, false);
  const host = HOSTS.find((module) => module.turnEnd?.recognizes(payload));
  const input = host ? host.turnEnd.read(payload) : null;
  event(root, 'hook_stop', { action_required: Boolean(state?.humanAction), ...(input ? { subagent: input.subagent, held_before: input.heldBefore } : {}) });
  if (state?.humanAction) return { systemMessage: `RIFF needs you: ${state.humanAction.reason}` };
  const run = currentRun(state);
  if (!host || input.subagent || !run || !drivesRun(run, payload)) return undefined;
  // The driver's turn end is a sign of life; it never makes a session the driver.
  noteHook(root, payload, { claim: false });
  if (autonomyMode(root) === 'guided') return undefined;
  // The session held here is the one that drives: the table answers it as the driver (a caller that names no
  // session gets no takeover of T-08 and no refusal of T-02).
  const action = nextAction(root, { env: {} });
  const message = decideTurnEnd({ run, guided: false, subagent: false, action });
  if (!message) return undefined;
  try {
    if (!countRefusal(root, run, action)) return undefined;
  } catch (error) {
    if (isLockBusy(error)) return undefined;
    throw error;
  }
  return host.turnEnd.hold(message);
}
