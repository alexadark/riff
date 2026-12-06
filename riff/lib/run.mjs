import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { listModules, now } from './core/cli.mjs';
import { event } from './core/events.mjs';
import { isLockBusy, withLockRetry, withLockWithin } from './core/lock.mjs';
import { CLI_SCRIPT, pathsFor, stateDirFor } from './core/paths.mjs';
import { readState, saveState } from './core/state.mjs';
import { localPath } from './safety.mjs';

// The run (docs/specs/data-contracts.md, D-003): state key `runs`, added here when the first run opens.
// `wave activate` opens a run when none is open and otherwise continues it; a passing `riff finish --check`
// or `riff run close` closes it. IDs count up and are never reused.
//
// The run records its driver, the session that drives it: `{ session, pid, host, session_env }`, and
// `heartbeat_at`, its last sign of life. The driver is recorded when a session with a known identity opens the run,
// activates or resumes a phase while no live driver holds it, or when a host hook of such a session runs then.
// Every RIFF command (one call in the dispatcher) and every hook of the driver's session refreshes the heartbeat.
// A driver is alive while its process exists and its heartbeat is recent (DRIVER_SILENCE_MS).
//
// Detached jobs (the second half of this file) let a validation or a review survive the death of its caller.

const SKIPPED_AFTER_TIMEOUT = 'skipped-after-timeout';

// A driver silent for longer than this, or whose process is gone, is dead: another session takes the run over.
export const DRIVER_SILENCE_MS = 15 * 60_000;
// The heartbeat is written at most this often, and waits this long at most for the state lock.
const HEARTBEAT_EVERY_MS = 2_000;
const HEARTBEAT_LOCK_WAIT_MS = 100;

const HOSTS = await Promise.all(listModules(new URL('./hosts/hooks/', import.meta.url))
  .map(async (name) => ({ name, module: await import(new URL(`./hosts/hooks/${name}.mjs`, import.meta.url)) })));

export function currentRun(state) {
  return state?.runs?.current ?? null;
}

export function lastRunId(state) {
  return Number(state?.runs?.last_id) || 0;
}

const runId = (number) => `R-${String(number).padStart(4, '0')}`;

// ---------- Who calls, and who drives ----------

const UNKNOWN = Object.freeze({ session: null, env: null, host: null, subagent: false });
const variableHolding = (env, value) => Object.keys(env).find((key) => env[key] === value) ?? null;

// The caller as far as RIFF can tell: `{ session, env, host, subagent }`, `session` null when it can't be told.
// - A host hook knows its session from the host's payload (`session_id`), and its host from the host module that
//   recognizes the payload.
// - RIFF_SESSION (with RIFF_HOST) names the session of a command explicitly.
// - Otherwise a command sees what its host puts in its environment. RIFF names no host variable: a variable holding
//   the driver's session marks the driver's own commands, its subagents included; once that variable is known
//   (`session_env`), another value in it marks another session.
// A caller that can't tell its session is never refused, never becomes the driver and never refreshes the heartbeat.
export function callerOf(driver, { env = process.env, payload = null } = {}) {
  if (payload) {
    const session = typeof payload.session_id === 'string' && payload.session_id ? payload.session_id : null;
    if (!session) return UNKNOWN;
    const host = HOSTS.find((entry) => entry.module.turnEnd?.recognizes(payload))?.name ?? null;
    return { session, env: variableHolding(env, session), host, subagent: typeof payload.agent_id === 'string' };
  }
  if (env.RIFF_SESSION) return { session: env.RIFF_SESSION, env: 'RIFF_SESSION', host: env.RIFF_HOST || null, subagent: false };
  if (!driver?.session) return UNKNOWN;
  const name = variableHolding(env, driver.session);
  if (name) return { session: driver.session, env: name, host: driver.host ?? null, subagent: false };
  const other = driver.session_env ? env[driver.session_env] : null;
  return other ? { session: other, env: driver.session_env, host: null, subagent: false } : UNKNOWN;
}

// 'self' for the driver's session, 'other' for another known session, 'unknown' when the caller can't tell.
export function relationTo(driver, caller) {
  if (!caller.session) return 'unknown';
  return driver?.session === caller.session ? 'self' : 'other';
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

export function driverAlive(driver, heartbeatAt, at = Date.now()) {
  const beat = Date.parse(heartbeatAt ?? '');
  return Boolean(driver?.session) && processAlive(driver.pid) && Number.isFinite(beat) && at - beat < DRIVER_SILENCE_MS;
}

// Shells and launchers between an agent's host and the RIFF process it runs.
const LAUNCHERS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'fish', 'csh', 'tcsh', 'env', 'nice', 'nohup', 'timeout', 'xargs']);

// The process of the session that runs this command or hook: the nearest ancestor that isn't a shell or a launcher.
// One `ps` call, made only when a driver is recorded or its process has changed.
function hostProcess(start = process.ppid) {
  const listing = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,comm='], { encoding: 'utf8' });
  if (listing.status !== 0) return start;
  const table = new Map(listing.stdout.split('\n').map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)).filter(Boolean)
    .map(([, pid, ppid, name]) => [Number(pid), { ppid: Number(ppid), name: path.basename(name.trim()).replace(/^-/, '') }]));
  let pid = start;
  for (let hops = 0; hops < 10; hops += 1) {
    const entry = table.get(pid);
    if (!entry || !LAUNCHERS.has(entry.name) || entry.ppid <= 1) break;
    pid = entry.ppid;
  }
  return pid;
}

const once = (compute) => { let value; let done = false; return () => { if (!done) { value = compute(); done = true; } return value; }; };

// Applies one sign of life of `caller` to the open run of `state`, which it changes in place. Returns null when
// nothing changes, else `{ kind: 'refreshed' | 'released' | 'claimed', previous }`.
// - The driver's session refreshes the heartbeat (at most every HEARTBEAT_EVERY_MS), notes a new process of the same
//   session and learns the variable that holds its session; `release` (the session's end) clears the heartbeat.
// - With `claim`, a known caller that isn't a subagent becomes the driver when the run has no live one.
function touch(state, caller, { claim = false, release = false } = {}, pidOf = once(hostProcess), at = Date.now()) {
  const run = currentRun(state);
  if (!run || !caller.session) return null;
  const driver = run.driver ?? null;
  if (driver?.session === caller.session) {
    if (release) {
      if (run.heartbeat_at === null) return null;
      run.heartbeat_at = null;
      return { kind: 'released', previous: driver };
    }
    const pidKnown = processAlive(driver.pid);
    const learn = !driver.session_env && caller.env;
    if (pidKnown && !learn && at - Date.parse(run.heartbeat_at ?? '') < HEARTBEAT_EVERY_MS) return null;
    run.heartbeat_at = new Date(at).toISOString();
    if (!pidKnown) driver.pid = pidOf();
    if (learn) driver.session_env = caller.env;
    return { kind: 'refreshed', previous: driver };
  }
  if (!claim || release || caller.subagent || driverAlive(driver, run.heartbeat_at, at)) return null;
  run.driver = { session: caller.session, pid: pidOf(), host: caller.host ?? null, session_env: caller.env ?? null };
  run.heartbeat_at = new Date(at).toISOString();
  return { kind: 'claimed', previous: driver };
}

function noteChange(root, run, change) {
  if (change?.kind === 'claimed') event(root, 'run_driver', { id: run.id, driver: run.driver, previous: change.previous });
}

// For a caller that holds the lock and saves the state itself. Returns the kind of change, or null.
export function touchRun(root, state, caller, options = {}) {
  if (insideRiffWork()) return null;
  const change = touch(state, caller, options);
  noteChange(root, currentRun(state), change);
  return change?.kind ?? null;
}

// Processes RIFF starts for its own work, and everything they start (a reviewer CLI and its own hooks), aren't the
// activity of a session.
const insideRiffWork = () => Boolean(process.env[JOB_ENV] || process.env.RIFF_REVIEW_CHILD);

// For a caller that doesn't hold the lock: a cheap read first, then one short wait for the lock. Never throws:
// a busy lock or a damaged state leaves the run as it was.
function noteActivity(root, caller, options = {}) {
  if (insideRiffWork()) return null;
  try {
    const file = pathsFor(root).state;
    if (!caller.session || !existsSync(file)) return null;
    const pidOf = once(hostProcess);
    if (!touch(JSON.parse(readFileSync(file, 'utf8')), caller, options, pidOf)) return null;
    return withLockWithin(root, HEARTBEAT_LOCK_WAIT_MS, () => {
      const state = readState(root);
      const change = touch(state, caller, options, pidOf);
      if (!change) return null;
      saveState(root, state);
      noteChange(root, currentRun(state), change);
      return change.kind;
    }, 50);
  } catch { return null; }
}

// A host hook's sign of life, from its payload. The turn-end hook passes `claim: false`, the session end `release`.
export function noteHook(root, payload, options = { claim: true }) {
  return noteActivity(root, callerOf(null, { payload }), options);
}

// The one call of the dispatcher for every RIFF command: refreshes the heartbeat when the command belongs to the
// driver's session. It never records a driver (`riff next` stays a reader), never fails the command and waits at
// most HEARTBEAT_LOCK_WAIT_MS.
export function heartbeat(cwd = process.cwd(), env = process.env) {
  try {
    // The checkout's top folder, found without starting Git: the nearest folder with a .git entry.
    let root = path.resolve(cwd);
    while (!existsSync(path.join(root, '.git'))) {
      if (path.dirname(root) === root) return;
      root = path.dirname(root);
    }
    const file = pathsFor(root).state;
    if (!existsSync(file)) return;
    const driver = currentRun(JSON.parse(readFileSync(file, 'utf8')))?.driver;
    if (driver) noteActivity(root, callerOf(driver, { env }));
  } catch { /* a heartbeat never fails a command */ }
}

// Why `caller` may not drive the run: another session holds it, alive and recently active. Null otherwise.
export function driverRefusal(state, caller) {
  const run = currentRun(state);
  if (!run?.driver || relationTo(run.driver, caller) !== 'other' || !driverAlive(run.driver, run.heartbeat_at)) return null;
  const { session, host, pid } = run.driver;
  return `Run ${run.id} is driven by session ${session} (${host ?? 'host not named'}, process ${pid}), last active at ${run.heartbeat_at}; this session doesn't drive it. It is taken over once that session ends or stays silent for ${DRIVER_SILENCE_MS / 60_000} minutes.`;
}

// ---------- Opening and closing ----------

// Opens a run when none is open and returns the open one; a known caller becomes its driver, also when the open run
// has no live driver. The caller holds the lock and saves the state.
export function ensureRun(root, state, caller = callerOf(currentRun(state)?.driver ?? null)) {
  if (currentRun(state)) {
    touchRun(root, state, caller, { claim: true });
    return state.runs.current;
  }
  const number = lastRunId(state) + 1;
  state.runs = { ...(state.runs ?? {}), current: { id: runId(number), started_at: now(), driver: null, heartbeat_at: null, skipped_reviewers: {}, review_counts: {} }, last_id: number };
  touch(state, caller, { claim: true });
  event(root, 'run_started', { id: state.runs.current.id, driver: state.runs.current.driver });
  return state.runs.current;
}

// Closes the open run, if any, and returns it. The caller holds the lock and saves the state right after. The
// reviewer updates kept while the lock was busy are merged into the run first, so its counts are whole, and every
// pending file is removed: those of the closing run are in it, any other belongs to a run already closed.
export function closeRun(root, state) {
  const run = currentRun(state);
  if (!run) return null;
  mergePendingUpdates(root, state)?.();
  state.runs.current = null;
  event(root, 'run_finished', { id: run.id, counts: run.review_counts ?? {}, skipped: run.skipped_reviewers ?? {} });
  return run;
}

// For callers that don't hold the lock: take it, close the open run and save.
export function closeOpenRun(root) {
  return withLockRetry(root, () => {
    const state = readState(root);
    const run = closeRun(root, state);
    if (run) saveState(root, state);
    return run;
  });
}

// ---------- Reviewer updates ----------
//
// A reviewer that gives a verdict counts against its profile's budget for the run (`noteReview`), and a profile that
// timed out is skipped until the run closes (`noteReviewerTimeout`). Each such update is written under the state
// lock. When another command holds the lock past UPDATE_LOCK_WAIT_MS (a validation runs its checks under it), the
// update is kept instead as a file of its own under the state folder (pathsFor(root).runUpdates), written whole by
// rename, so two that arrive together both stay:
//   { run, kind: 'count' | 'timeout', profile, at }
// `run` is the id of the run open when the file was written; with no run open, nothing is written, as under the lock.
// Reviewer selection reads the files of the open run through openRunQuietly, so a budget or a timeout holds before
// they are merged. The next update made under the lock (updateRun) merges the files of the open run into it, and the
// close of the run (closeRun) does the same before it closes; both remove every file they read, a file of another
// run (one that closed meanwhile) unapplied.

const UPDATE_LOCK_WAIT_MS = 2_000;

function applyUpdate(run, { kind, profile }) {
  if (kind === 'count') run.review_counts = { ...(run.review_counts ?? {}), [profile]: (run.review_counts?.[profile] ?? 0) + 1 };
  else if (kind === 'timeout') run.skipped_reviewers = { ...(run.skipped_reviewers ?? {}), [profile]: SKIPPED_AFTER_TIMEOUT };
}

// The pending files, oldest first, each with its update (null when it can't be read).
function pendingUpdates(root) {
  const folder = pathsFor(root).runUpdates;
  let names;
  try { names = readdirSync(folder).filter((name) => name.endsWith('.json')).sort(); } catch { return []; }
  return names.map((name) => {
    const update = readJsonFile(path.join(folder, name));
    return { file: path.join(folder, name), update: typeof update?.run === 'string' && typeof update.profile === 'string' ? update : null };
  });
}

// Merges the pending updates of the open run of `state` into it. Returns null when there is no pending file, else
// the function that removes every file read, to call once the state is saved.
function mergePendingUpdates(root, state) {
  const pending = pendingUpdates(root);
  if (!pending.length) return null;
  const run = currentRun(state);
  for (const { update } of pending) if (run && update?.run === run.id) applyUpdate(run, update);
  return () => { for (const { file } of pending) { try { unlinkSync(file); } catch { /* already merged */ } } };
}

// Keeps an update that couldn't take the lock, for the run open now. Returns the file, or null with no open run.
function keepPendingUpdate(root, update) {
  let run;
  try { run = currentRun(readState(root)); } catch { return null; }
  if (!run) return null;
  const folder = localPath(root, pathsFor(root).runUpdates);
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `${Date.now()}-${process.pid}-${randomBytes(4).toString('hex')}.json`);
  writeAtomic(file, `${JSON.stringify({ run: run.id, ...update, at: now() })}\n`);
  return file;
}

// Applies one update to the open run under the lock, with the pending ones; nothing happens when no run is open.
// When the lock stays busy, the update is kept as a pending file (keepPendingUpdate) and an event says so.
function updateRun(root, update) {
  try {
    withLockWithin(root, UPDATE_LOCK_WAIT_MS, () => {
      const state = readState(root);
      const run = currentRun(state);
      if (!run) return;
      const merged = mergePendingUpdates(root, state);
      applyUpdate(run, update);
      saveState(root, state);
      merged?.();
    });
  } catch (error) {
    if (!isLockBusy(error)) throw error;
    // The verdict is given already: an update that can't even be kept never fails the review, and says why.
    let file = null;
    try { file = keepPendingUpdate(root, update); }
    catch (keepError) { event(root, 'run_update_skipped', { reason: `lock busy; ${keepError.message}`, ...update }); return; }
    if (file) event(root, 'run_update_pending', { reason: 'lock busy', ...update, file: path.basename(file) });
  }
}

// A review that produced a verdict counts against its profile for the rest of the run.
export function noteReview(root, profile) {
  updateRun(root, { kind: 'count', profile });
}

// A profile that timed out is skipped until the run closes.
export function noteReviewerTimeout(root, profile) {
  updateRun(root, { kind: 'timeout', profile });
}

// The open run as reviewers see it, read without the lock: a missing or unreadable state means no run. The updates
// kept while the lock was busy count already: reviewer selection (review/chain.mjs) and doctor read the counts and
// skips from here.
export function openRunQuietly(root) {
  let run;
  try { run = currentRun(readState(root)); } catch { return null; }
  if (!run) return run;
  const updates = pendingUpdates(root).filter(({ update }) => update?.run === run.id);
  if (!updates.length) return run;
  const copy = { ...run };
  for (const { update } of updates) applyUpdate(copy, update);
  return copy;
}

// ---------- Detached jobs ----------
//
// `riff review run` and `riff wave validate --run` do their work in a process detached from the caller (its own
// session and process group), with everything under <state folder>/jobs/<id>/:
//   job.json   what runs: { id, kind, key, phases, types, candidate, head, args, run, started_at }
//   pid        the job's process, written by the job when it starts
//   out, err   its standard output and error
//   exit.json  { code, finished_at }, written by the job when it ends
//   picked     present once its output was handed to a caller
// The caller waits and relays the output byte for byte with the exit code. When the caller dies, the job goes on.
// A job is `running`, `finished` (exit.json) or `failed` (its process died without exit.json). The same work (the
// same key) running, or finished and never handed over, is joined instead of started again.

export const JOB_ENV = 'RIFF_JOB';
const JOB_POLL_MS = 25;
// A job that hasn't written its pid after this long never started.
const JOB_START_GRACE_MS = 30_000;
const WAITER_HEARTBEAT_MS = 60_000;

const jobsFolder = (root) => path.join(root, stateDirFor(root), 'jobs');
const readText = (file) => { try { return readFileSync(file, 'utf8'); } catch { return null; } };
const readJsonFile = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function writeAtomic(file, text) {
  const temporary = `${file}.tmp-${process.pid}`;
  writeFileSync(temporary, text);
  renameSync(temporary, file);
}

function readJob(dir) {
  const job = readJsonFile(path.join(dir, 'job.json'));
  if (!job) return null;
  const pid = Number(readText(path.join(dir, 'pid'))) || null;
  let exit = readJsonFile(path.join(dir, 'exit.json'));
  let status = exit ? 'finished' : 'running';
  if (!exit && (pid ? !processAlive(pid) : Date.now() - Date.parse(job.started_at) > JOB_START_GRACE_MS)) {
    // The job writes exit.json before its process ends: read it once more before calling the job failed.
    exit = readJsonFile(path.join(dir, 'exit.json'));
    status = exit ? 'finished' : 'failed';
  }
  return { ...job, dir, pid, status, exit: exit?.code ?? null, finished_at: exit?.finished_at ?? null, picked: existsSync(path.join(dir, 'picked')) };
}

// Every job of the project, oldest first (job IDs start with their start time).
export function listJobs(root) {
  const folder = jobsFolder(root);
  if (!existsSync(folder)) return [];
  return readdirSync(folder).sort().map((name) => readJob(path.join(folder, name))).filter(Boolean);
}

export function latestJob(root, match) {
  return listJobs(root).filter(match).at(-1) ?? null;
}

// Starts the work in a detached process, or returns the same work (same key) running or finished and never handed
// over. `args` are the RIFF command's own arguments; the job runs that command with JOB_ENV set.
export function detachedJob(root, { kind, key, phases = [], types = [], candidate = null, head = null, args }) {
  const same = listJobs(root).filter((job) => job.key === key).at(-1);
  if (same && (same.status === 'running' || (same.status === 'finished' && !same.picked))) return same;
  const id = `${now().replace(/[:.]/g, '-')}-${kind}-${process.pid}`;
  const dir = localPath(root, path.join(stateDirFor(root), 'jobs', id));
  mkdirSync(dir, { recursive: true });
  const job = { id, kind, key, phases, types, candidate, head, args, run: currentRun(readJsonFile(pathsFor(root).state))?.id ?? null, started_at: now() };
  writeAtomic(path.join(dir, 'job.json'), `${JSON.stringify(job, null, 2)}\n`);
  const out = openSync(path.join(dir, 'out'), 'w');
  const err = openSync(path.join(dir, 'err'), 'w');
  try {
    const child = spawn(process.execPath, [CLI_SCRIPT, ...args], { cwd: root, detached: true, stdio: ['ignore', out, err], env: { ...process.env, [JOB_ENV]: dir } });
    // A job that can't start never writes its pid: the waiter reports it failed after JOB_START_GRACE_MS.
    child.on('error', () => {});
    child.unref();
  } finally { closeSync(out); closeSync(err); }
  return readJob(dir);
}

// Inside the detached process: notes its pid and, when it ends short of being killed, its exit status. False
// outside a job.
export function beginJob() {
  const dir = process.env[JOB_ENV];
  if (!dir) return false;
  // The commands this job runs don't inherit the job: a project whose own checks call RIFF would otherwise
  // write its pid and exit status over the job's, and behave as RIFF's own child processes.
  delete process.env[JOB_ENV];
  writeAtomic(path.join(dir, 'pid'), String(process.pid));
  process.once('exit', (code) => {
    try { writeAtomic(path.join(dir, 'exit.json'), `${JSON.stringify({ code, finished_at: now() })}\n`); } catch { /* the waiter reports it failed */ }
  });
  return true;
}

// Waits for the job to end. A review holds no lock, so the waiting session keeps its heartbeat meanwhile.
export function awaitJob(root, job) {
  let current = job;
  let beat = Date.now();
  while (current.status === 'running') {
    pause(JOB_POLL_MS);
    if (Date.now() - beat > WAITER_HEARTBEAT_MS) { beat = Date.now(); heartbeat(root); }
    current = readJob(job.dir) ?? current;
  }
  return current;
}

// Hands an ended job over to the caller: its output byte for byte and its exit code. A job whose process died
// without a result fails with a message that says to run `again` once more.
export function relayJob(job, again) {
  writeFileSync(path.join(job.dir, 'picked'), `${now()}\n`);
  if (job.status === 'failed') {
    process.stderr.write(`RIFF: the detached ${job.kind} ${job.id} stopped without a result (its process ended early); nothing of it was recorded. Run ${again} again.\n`);
    process.exitCode = 1;
    return;
  }
  const out = readText(path.join(job.dir, 'out'));
  const err = readText(path.join(job.dir, 'err'));
  if (out) process.stdout.write(out);
  if (err) process.stderr.write(err);
  process.exitCode = job.exit ?? 1;
}
