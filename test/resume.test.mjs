// A run cut in the middle resumes at the right step (P-021): detached validations and reviews, the run's driver
// and its heartbeat, the kill-point table on the twelve-phase fixture, and the turn-end hook of the driver only.
//
// A session here is a stand-in host: a long-lived process that runs RIFF commands for one session identity
// (RIFF_SESSION), so the commands it runs see it as the agent's process. Killing the session kills its process
// group, as a host crash would; a detached job lives in its own group and goes on.
import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { commandWords } from '../riff/lib/pilot/facts.mjs';
import { nextAction } from '../riff/lib/pilot/index.mjs';
import { decideTurnEnd } from '../riff/lib/hooks/stop.mjs';
import { driverAlive, DRIVER_SILENCE_MS } from '../riff/lib/run.mjs';
import { hostIntegrations } from './helpers/hosts.mjs';
import { baseEnv, cleanup, CLI, git } from './helpers/reviewers.mjs';
import { drive, riff, setupProject } from './fixtures/twelve-phases/driver.mjs';

const REFERENCE = process.argv.includes('--reference');
const sessions = [];
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const SESSION_HOST = `
const { spawnSync } = require('node:child_process');
let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  for (let index = buffer.indexOf('\\n'); index >= 0; index = buffer.indexOf('\\n')) {
    const { args, env } = JSON.parse(buffer.slice(0, index));
    buffer = buffer.slice(index + 1);
    const result = spawnSync(process.execPath, args, { encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 });
    process.stdout.write(JSON.stringify({ status: result.status, stdout: result.stdout, stderr: result.stderr }) + '\\n');
  }
});
`;

// A stand-in host session. `id` null gives a session that tells RIFF nothing about itself.
function session(root, id, env = {}) {
  const sessionEnv = { ...baseEnv(root), ...(id ? { RIFF_SESSION: id } : {}), ...env };
  const child = spawn(process.execPath, ['-e', SESSION_HOST], { cwd: root, env: { ...process.env, ...sessionEnv }, detached: true, stdio: ['pipe', 'pipe', 'inherit'] });
  sessions.push(child);
  const waiting = [];
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (let index = buffer.indexOf('\n'); index >= 0; index = buffer.indexOf('\n')) {
      waiting.shift()(JSON.parse(buffer.slice(0, index)));
      buffer = buffer.slice(index + 1);
    }
  });
  const run = (args, extra = {}) => new Promise((resolve) => {
    waiting.push(resolve);
    child.stdin.write(`${JSON.stringify({ args: [CLI, ...args], env: extra })}\n`);
  });
  const ok = async (args, extra) => {
    const result = await run(args, extra);
    if (result.status !== 0 && result.status !== 75) throw new Error(`riff ${args.join(' ')} exited ${result.status} in ${id}:\n${result.stderr}${result.stdout}`);
    return result.stdout;
  };
  return {
    id, pid: child.pid, env: { ...process.env, ...sessionEnv }, run, ok,
    next: async () => JSON.parse(await ok(['next', '--json'])),
    // Starts a command without waiting for it, so the session can be killed in the middle.
    start: (args, extra = {}) => { child.stdin.write(`${JSON.stringify({ args: [CLI, ...args], env: extra })}\n`); },
    kill: () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } },
  };
}

const jobsDir = (root) => path.join(root, '.riff-data', 'jobs');
const jobDirs = (root) => (existsSync(jobsDir(root)) ? readdirSync(jobsDir(root)).sort().map((name) => path.join(jobsDir(root), name)) : []);
const readState = (root) => JSON.parse(readFileSync(path.join(root, '.riff-data', 'state.json'), 'utf8'));
const writeState = (root, state) => writeFileSync(path.join(root, '.riff-data', 'state.json'), `${JSON.stringify(state, null, 2)}\n`);
const events = (root) => readFileSync(path.join(root, '.riff-data', 'events.ndjson'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// Waits until the jobs folder holds one more job than `before` whose process has started; returns its folder.
async function newJob(root, before) {
  for (let tries = 0; tries < 400; tries += 1) {
    const fresh = jobDirs(root).filter((dir) => !before.includes(dir) && existsSync(path.join(dir, 'pid')));
    if (fresh.length) return fresh[0];
    await pause(25);
  }
  throw new Error('no detached job started');
}

async function jobEnded(dir) {
  for (let tries = 0; tries < 800; tries += 1) {
    if (existsSync(path.join(dir, 'exit.json'))) return JSON.parse(readFileSync(path.join(dir, 'exit.json'), 'utf8'));
    await pause(25);
  }
  throw new Error(`job ${dir} never ended`);
}

// Stand-in reviewer CLIs that take `seconds` before answering like the fixture's own.
function slowReviewers(root, seconds) {
  const env = {};
  for (const via of ['codex', 'claude', 'opencode', 'agy']) {
    const file = path.join(root, '.fixture-home', `slow-${via}`);
    writeFileSync(file, `#!/bin/sh\ncase "$1" in --version) ;; *) sleep ${seconds};; esac\nexec "${path.join(root, '.fixture-home', `fake-${via}`)}" "$@"\n`);
    chmodSync(file, 0o755);
    env[`RIFF_REVIEW_${via.toUpperCase()}_BIN`] = file;
  }
  return env;
}

// What the run left: phase statuses, the delivered tree, and how often each validation and review ran.
function outcome(root) {
  const state = readState(root);
  const ran = (type) => events(root).filter((entry) => entry.type === type).map((entry) => `${entry.phase ?? '-'}:${entry.reviewType ?? 'validation'}`).sort();
  return {
    phases: Object.fromEntries(state.phases.map((phase) => [phase.id, phase.status])),
    tree: git(root, 'rev-parse', 'HEAD^{tree}'),
    commits: git(root, 'rev-list', '--count', 'HEAD'),
    validations: ran('validation'),
    reviews: ran('review_run'),
    run: state.runs.current,
    runs: state.runs.last_id,
  };
}

// The uninterrupted run, in a child process so that it proceeds beside the cut run.
function referenceRun() {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [fileURLToPath(import.meta.url), '--reference'], { maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${error.message}\n${stderr}`));
      else resolve(JSON.parse(stdout));
    });
  });
}

if (REFERENCE) {
  const root = setupProject();
  try {
    const actions = drive(root);
    riff(root, ...actions.at(-1).command);
    process.stdout.write(JSON.stringify(outcome(root)));
  } finally { cleanup(); }
}

// What the agent does for an action, as the fixture driver does it, in the given session.
async function act(root, current, action, { record = true, env } = {}) {
  if (action.command === null) {
    if (action.action === 'build') {
      mkdirSync(path.join(root, 'src'), { recursive: true });
      writeFileSync(path.join(root, 'src', `${action.phase}.txt`), `${action.phase}\n`);
      git(root, 'add', '--', `src/${action.phase}.txt`);
    } else if (action.action === 'commit') git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', `Deliver ${action.phase}`);
    else throw new Error(`no step for ${action.action}: ${action.reason}`);
    return;
  }
  if (action.action === 'improve') writeFileSync(path.join(root, action.command[action.command.indexOf('--file') + 1]), '[]\n');
  const output = await current.ok(action.command, env);
  if (record && ['review', 'delivery-review'].includes(action.action)) {
    for (const command of [JSON.parse(output).record ?? []].flat()) await current.ok(commandWords(command).slice(1));
  }
}

const isPhase = (name, phase) => (action) => action.action === name && action.phase === phase;

// Each kill point: the step, how the session dies there, and the action `riff next` gives a new session.
const KILL_POINTS = [
  { label: 'after an activation', at: isPhase('activate', 'p02'), cut: 'after', expect: 'resume' },
  { label: 'after the red run', at: isPhase('expect-red', 'p02'), cut: 'after', expect: 'resume' },
  { label: 'after the build', at: isPhase('build', 'p02'), cut: 'after', expect: 'resume' },
  { label: 'while the validation runs', at: isPhase('validate', 'p02'), cut: 'during', expect: 'resume' },
  { label: 'while the review runs', at: isPhase('review', 'p02'), cut: 'slow', expect: 'wait' },
  { label: 'after the commit', at: isPhase('commit', 'p02'), cut: 'after', expect: 'resume' },
  { label: 'after a batch review, before its records', at: (action) => action.action === 'review' && action.command.includes('p03,p04'), cut: 'unrecorded', expect: 'record' },
  { label: 'after a completion', at: isPhase('complete', 'p05'), cut: 'after', expect: 'activate' },
  { label: 'after the improvement pass', at: isPhase('improve', 'p12'), cut: 'after', expect: 'resume' },
  { label: 'after the delivery review, before its record', at: (action) => action.action === 'delivery-review', cut: 'unrecorded', expect: 'record' },
  { label: 'before the final report', at: (action) => action.action === 'final-report', cut: 'before', expect: 'final-report' },
];

if (!REFERENCE) {
  test.after(() => {
    for (const child of sessions) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }
    cleanup();
  });

  test('a validation and a review go on after their caller dies; status reports them and the result is never run twice', async () => {
    const root = setupProject();
    const first = session(root, 'session-first');
    await first.ok(['wave', 'activate', 'p01']);
    await first.ok(['wave', 'validate', 'p01', '--expect-red']);
    mkdirSync(path.join(root, 'src'), { recursive: true });
    writeFileSync(path.join(root, 'src', 'p01.txt'), 'p01\n');
    git(root, 'add', '--', 'src/p01.txt');
    // A validation whose check takes a while: the caller is killed while it runs.
    const validate = ['wave', 'validate', 'p01', '--run', '--command', '["node","-e","setTimeout(() => {}, 1500)"]', '--paths', '["src/p01.txt"]'];
    first.start(validate);
    const job = await newJob(root, []);
    first.kill();
    const second = session(root, 'session-second');
    assert.match(await second.ok(['wave', 'validate', 'p01', '--status']), /running/);
    // The same command again waits for the running job instead of starting another.
    assert.match(await second.ok(validate), /^Validation pass recorded for p01\.\n/);
    assert.equal(jobDirs(root).length, 1);
    assert.equal((await jobEnded(job)).code, 0);
    assert.equal(readState(root).phases.find((phase) => phase.id === 'p01').validation.status, 'pass');
    assert.equal(existsSync(path.join(root, '.riff-data', 'write.lock')), false, 'no lock is left behind');
    assert.match(await second.ok(['wave', 'validate', 'p01', '--status']), /^Validation pass recorded for p01\./);
    // A review the same way, with a slow stand-in reviewer.
    const before = jobDirs(root);
    second.start(['review', 'run', '--type', 'functional', '--phase', 'p01'], slowReviewers(root, 2));
    const review = await newJob(root, before);
    second.kill();
    const third = session(root, 'session-third');
    assert.equal(JSON.parse(await third.ok(['review', 'status'])).status, 'running');
    const result = JSON.parse(await third.ok(['review', 'status', '--wait']));
    assert.deepEqual([result.type, result.phase, result.status], ['functional', 'p01', 'pass']);
    assert.match(result.record, /^riff wave review p01 --type functional --status pass /);
    assert.equal((await jobEnded(review)).code, 0);
    assert.equal(events(root).filter((entry) => entry.type === 'review_run').length, 1, 'the review ran once');
    // The finished result is picked up by the pilot: its record command, not a second review.
    const next = await third.next();
    assert.deepEqual([next.action, next.command], ['record', commandWords(result.record).slice(1)]);
  });

  test('the kill-point table: a new session picks the run up at the right step and ends where an uninterrupted run ends', async () => {
    const reference = referenceRun();
    const root = setupProject();
    const saved = { ...process.env };
    Object.assign(process.env, baseEnv(root));
    const seen = [];
    let count = 0;
    let current = session(root, `session-${count}`);
    // The action the new session's `riff next` gave, which the loop then executes.
    let told = null;
    try {
      const actions = [];
      for (;;) {
        const action = told ?? nextAction(root, { env: current.env });
        // The same action right after it was executed is a loop; across a cut it is the new session's first step.
        if (!told) assert.notDeepEqual(action, actions.at(-1), `the pilot repeated ${JSON.stringify(action)}`);
        told = null;
        actions.push(action);
        assert.ok(actions.length < 400, 'no final report after 400 actions');
        const point = KILL_POINTS.find((entry) => !seen.some(([label]) => label === entry.label) && entry.at(action));
        if (!point) {
          if (['final-report', 'stop'].includes(action.action)) break;
          await act(root, current, action);
          continue;
        }
        if (point.cut === 'after') await act(root, current, action);
        else if (point.cut === 'before') { /* the session dies before the step */ }
        else if (point.cut === 'unrecorded') await act(root, current, action, { record: false });
        else {
          const before = jobDirs(root);
          current.start(action.command, point.cut === 'slow' ? slowReviewers(root, 2) : {});
          const job = await newJob(root, before);
          current.kill();
          if (point.cut === 'during') await jobEnded(job);
        }
        current.kill();
        current = session(root, `session-${++count}`);
        told = await current.next();
        seen.push([point.label, told.action]);
        assert.equal(told.action, point.expect, `${point.label}: ${told.reason}`);
      }
      assert.equal(actions.at(-1).action, 'final-report', JSON.stringify(actions.at(-1)));
      await current.ok(actions.at(-1).command);
      assert.deepEqual(seen.map(([label]) => label), KILL_POINTS.map((entry) => entry.label));
      assert.deepEqual(outcome(root), await reference);
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  });

  test('the run records its driver and heartbeat; another live session is told who drives and refused; a dead driver is taken over', async () => {
    const root = setupProject();
    const driver = session(root, 'session-driver', { RIFF_HOST: 'standin-host' });
    await driver.ok(['wave', 'activate', 'p01']);
    let run = readState(root).runs.current;
    assert.deepEqual(run.driver, { session: 'session-driver', pid: driver.pid, host: 'standin-host', session_env: 'RIFF_SESSION' });
    assert.ok(Date.now() - Date.parse(run.heartbeat_at) < 60_000);
    assert.deepEqual(events(root).find((entry) => entry.type === 'run_started').driver, run.driver);
    // Any RIFF command of the driver's session refreshes the heartbeat (one call in the dispatcher).
    const silent = readState(root);
    silent.runs.current.heartbeat_at = '2026-01-01T00:00:00.000Z';
    writeState(root, silent);
    await driver.ok(['run', 'status']);
    run = readState(root).runs.current;
    assert.ok(Date.now() - Date.parse(run.heartbeat_at) < 60_000, run.heartbeat_at);
    // Another live session is told who drives, by riff next and by wave resume, and drives nothing.
    const other = session(root, 'session-other');
    const stateBefore = readFileSync(path.join(root, '.riff-data', 'state.json'), 'utf8');
    const told = await other.next();
    assert.equal(readFileSync(path.join(root, '.riff-data', 'state.json'), 'utf8'), stateBefore, 'another session\'s riff next writes nothing');
    assert.equal(told.action, 'stop');
    assert.match(told.reason, /session-driver/);
    const refused = await other.run(['wave', 'resume', 'p01']);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /session-driver/);
    // The driver's own commands, and a command that can't tell its session, are never refused.
    assert.equal((await driver.next()).action, 'expect-red');
    assert.equal((await session(root, null).next()).action, 'expect-red');
    // A dead driver is taken over by the next session that resumes.
    driver.kill();
    await pause(100);
    const taken = await other.next();
    assert.deepEqual([taken.action, taken.command], ['resume', ['wave', 'resume', 'p01']]);
    await other.ok(taken.command);
    assert.equal(readState(root).runs.current.driver.session, 'session-other');
    assert.equal((await other.next()).action, 'expect-red');
    // A driver whose process lives but that stayed silent past the limit is dead too.
    const beat = new Date(Date.now() - DRIVER_SILENCE_MS - 1000).toISOString();
    assert.equal(driverAlive({ session: 's', pid: process.pid }, new Date().toISOString()), true);
    assert.equal(driverAlive({ session: 's', pid: process.pid }, beat), false);
    // A host hook names its session in its payload: it takes over a dead driver, with the host it came from.
    const hooks = hostIntegrations().filter((host) => host.files.hooks);
    const module = await import(hooks[0].files.hooks);
    other.kill();
    await pause(100);
    const payload = { ...module.turnEnd.input(), hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'true' }, session_id: 'session-hook' };
    const hook = spawnSync(process.execPath, [CLI, 'hook', 'pre-tool'], { cwd: root, encoding: 'utf8', env: { ...process.env, ...baseEnv(root) }, input: JSON.stringify(payload) });
    assert.equal(hook.status, 0, hook.stderr);
    assert.deepEqual([readState(root).runs.current.driver.session, readState(root).runs.current.driver.host], ['session-hook', hooks[0].name]);
  });

  test('the turn-end hook holds only the driver session, and a wait tells the agent to start nothing', async () => {
    const root = setupProject();
    const driver = session(root, 'session-driver');
    await driver.ok(['wave', 'activate', 'p01']);
    for (const host of hostIntegrations().filter((entry) => entry.files.hooks)) {
      const module = await import(host.files.hooks);
      const endTurn = (sessionId) => {
        const result = spawnSync(process.execPath, [CLI, 'hook', 'stop'], { cwd: root, encoding: 'utf8', env: { ...process.env, ...baseEnv(root) }, input: JSON.stringify({ ...module.turnEnd.input(), session_id: sessionId }) });
        assert.equal(result.status, 0, result.stderr);
        return module.turnEnd.heldMessage(JSON.parse(result.stdout));
      };
      assert.match(endTurn('session-driver') ?? '', /expect-red/, host.name);
      assert.equal(endTurn('session-other'), null, host.name);
      const state = readState(root);
      delete state.stop_hook;
      writeState(root, state);
    }
    const message = decideTurnEnd({ run: { id: 'R-0001' }, guided: false, subagent: false, action: { action: 'wait', phase: 'p01', command: ['review', 'status', '--wait', '--phase', 'p01'], reason: 'The functional review of p01 is still running detached.' } });
    assert.match(message, /riff review status --wait --phase p01/);
    assert.match(message, /don't start it again/i);
    assert.doesNotMatch(message, /riff review run/);
  });
}

// Outside the reference child, which prints only its outcome.
if (!REFERENCE) test('a command that a job runs never takes the job folder for its own', () => {
  // A project whose own checks call RIFF: the nested process must not write its pid or exit status over the job's.
  const dir = mkdtempSync(path.join(tmpdir(), 'riff-job-'));
  try {
    const module = JSON.stringify(new URL('../riff/lib/run.mjs', import.meta.url).href);
    const nested = `import { beginJob } from ${module}; process.stdout.write(String(beginJob()));`;
    const job = `import { spawnSync } from 'node:child_process'; import { beginJob } from ${module};
      const first = beginJob();
      const inner = spawnSync(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(nested)}], { encoding: 'utf8' });
      process.stdout.write(JSON.stringify({ first, inner: inner.stdout, pid: process.pid }));`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', job], { encoding: 'utf8', env: { ...process.env, RIFF_JOB: dir } });
    const seen = JSON.parse(result.stdout);
    assert.deepEqual([seen.first, seen.inner], [true, 'false']);
    assert.equal(readFileSync(path.join(dir, 'pid'), 'utf8'), String(seen.pid));
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'exit.json'), 'utf8')).code, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
