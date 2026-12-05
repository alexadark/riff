import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { decideTurnEnd } from '../riff/lib/hooks/stop.mjs';
import { hostIntegrations } from './helpers/hosts.mjs';
import { baseEnv, cleanup } from './helpers/reviewers.mjs';
import { drive, execute, setupProject } from './fixtures/twelve-phases/driver.mjs';

test.after(cleanup);

// Every host integration that declares hook handling, with its module: the test never names a host.
const HOSTS = await Promise.all(hostIntegrations().filter((host) => host.files.hooks).map(async (host) => ({ name: host.name, module: await import(host.files.hooks) })));

const STATE = (root) => path.join(root, '.riff-data', 'state.json');
const EVENTS = (root) => path.join(root, '.riff-data', 'events.ndjson');
const readState = (root) => JSON.parse(readFileSync(STATE(root), 'utf8'));
const events = (root) => existsSync(EVENTS(root)) ? readFileSync(EVENTS(root), 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];

// The turn-end command a host's project configuration registers, as `riff init` wrote it under .<host>/.
function stopCommand(root, host) {
  const folder = path.join(root, `.${host}`);
  for (const name of readdirSync(folder).filter((file) => file.endsWith('.json'))) {
    const config = JSON.parse(readFileSync(path.join(folder, name), 'utf8'));
    const hook = (config.hooks?.Stop ?? []).flatMap((group) => group.hooks ?? []).find((entry) => / hook stop /.test(entry.command));
    if (hook) return hook;
  }
  throw new Error(`.${host}/ registers no turn-end hook`);
}

// Runs the registered command with the host's own turn-end input, as the host would.
function endTurn(root, host, options = {}) {
  const hook = stopCommand(root, host.name);
  const started = Date.now();
  const result = spawnSync('/bin/sh', ['-c', hook.command], { cwd: root, encoding: 'utf8', env: { ...process.env, ...baseEnv(root) }, input: JSON.stringify(host.module.turnEnd.input(options)) });
  assert.equal(result.status, 0, `${host.name}: ${result.stderr}`);
  return { output: JSON.parse(result.stdout), ms: Date.now() - started, limitMs: hook.timeout * 1000 };
}

// Executes one action with the environment the fixture's commands get.
function executeAs(root, action) {
  const saved = { ...process.env };
  Object.assign(process.env, baseEnv(root));
  try { execute(root, action); }
  finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}

// The hold, read back through the host's own format; null when the hook let the turn end.
const held = (host, output) => host.module.turnEnd.heldMessage(output);

test('the rule holds only an open run with an action left, in loop mode, for the main agent', () => {
  const run = { id: 'R-0001' };
  const action = (name) => ({ action: name, phase: 'p01', command: ['wave', 'validate', 'p01'], reason: 'why' });
  const cases = [
    ['an open run with an action left', { run, guided: false, subagent: false, action: action('expect-red') }, true],
    ['no run open', { run: null, guided: false, subagent: false, action: action('activate') }, false],
    ['guided mode', { run, guided: true, subagent: false, action: action('build') }, false],
    ['the next action is stop', { run, guided: false, subagent: false, action: action('stop') }, false],
    ['the final report', { run, guided: false, subagent: false, action: action('final-report') }, false],
    ['a subagent turn end', { run, guided: false, subagent: true, action: action('build') }, false],
  ];
  for (const [name, input, expected] of cases) assert.equal(Boolean(decideTurnEnd(input)), expected, name);
  const message = decideTurnEnd(cases[0][1]);
  assert.match(message, /expect-red/);
  assert.match(message, /riff wave validate p01/);
  assert.match(message, /riff next --json/);
});

test('every host integration is told to continue in the middle of the run, and left alone after the final report', () => {
  const root = setupProject();
  // No run is open before the first activation.
  for (const host of HOSTS) assert.equal(held(host, endTurn(root, host).output), null, host.name);
  executeAs(root, { action: 'activate', phase: 'p01', command: ['wave', 'activate', 'p01'] });
  for (const host of HOSTS) {
    const before = readState(root);
    const eventsBefore = events(root).length;
    const { output, ms, limitMs } = endTurn(root, host);
    const message = held(host, output);
    assert.match(message ?? '', /expect-red/, `${host.name}: ${JSON.stringify(output)}`);
    assert.match(message, /riff wave validate p01 --expect-red/);
    assert.ok(ms < limitMs, `${host.name} answered in ${ms} ms`);
    // Nothing in the state changed beyond the hook's own key, and the only new events are its own.
    const after = readState(root);
    const { stop_hook: stopHook, ...rest } = after;
    const { stop_hook: _old, ...restBefore } = before;
    assert.deepEqual(rest, restBefore);
    assert.equal(stopHook.refusals, 1);
    assert.ok(events(root).slice(eventsBefore).every((entry) => entry.type === 'hook_stop'), host.name);
    // A subagent's turn end is never held.
    assert.equal(held(host, endTurn(root, host, { subagent: true }).output), null, `${host.name} subagent`);
    // Guided mode says nothing.
    const config = path.join(root, '.riff-data', 'config.json');
    const original = readFileSync(config, 'utf8');
    writeFileSync(config, JSON.stringify({ ...JSON.parse(original), preferences: { ...JSON.parse(original).preferences, autonomy: 'guided' } }));
    assert.equal(held(host, endTurn(root, host).output), null, `${host.name} guided`);
    writeFileSync(config, original);
    // The next host starts from a count of zero.
    const state = readState(root);
    delete state.stop_hook;
    writeFileSync(STATE(root), `${JSON.stringify(state, null, 2)}\n`);
  }
  const actions = drive(root);
  assert.equal(actions.at(-1).action, 'final-report');
  for (const host of HOSTS) assert.equal(held(host, endTurn(root, host).output), null, `${host.name} at the final report`);
  executeAs(root, actions.at(-1));
  assert.equal(readState(root).runs.current, null);
  for (const host of HOSTS) assert.equal(held(host, endTurn(root, host).output), null, `${host.name} after the final report`);
});

test('three refusals in a row with no new RIFF event let the turn end and record run_stalled', () => {
  const root = setupProject();
  executeAs(root, { action: 'activate', phase: 'p01', command: ['wave', 'activate', 'p01'] });
  for (const host of HOSTS) {
    const holds = [1, 2, 3, 4].map((turn) => held(host, endTurn(root, host, { heldBefore: turn > 1 }).output));
    assert.deepEqual(holds.map(Boolean), [true, true, true, false], host.name);
    const stalled = events(root).filter((entry) => entry.type === 'run_stalled');
    assert.equal(stalled.length, HOSTS.indexOf(host) + 1, host.name);
    assert.deepEqual([stalled.at(-1).id, stalled.at(-1).last_action], [readState(root).runs.current.id, 'expect-red']);
    assert.equal(readState(root).stop_hook.refusals, 0);
    // A new RIFF event in between restarts the count: the turn is held again.
    assert.ok(held(host, endTurn(root, host).output), host.name);
    assert.equal(readState(root).stop_hook.refusals, 1);
    writeFileSync(EVENTS(root), `${readFileSync(EVENTS(root), 'utf8')}${JSON.stringify({ at: new Date().toISOString(), type: 'validation_recorded' })}\n`);
    assert.ok(held(host, endTurn(root, host).output), host.name);
    assert.equal(readState(root).stop_hook.refusals, 1, `${host.name}: the new event reset the count`);
    const state = readState(root);
    state.stop_hook.refusals = 0;
    writeFileSync(STATE(root), `${JSON.stringify(state, null, 2)}\n`);
  }
});

test('a busy lock lets the turn end without holding', () => {
  const root = setupProject();
  executeAs(root, { action: 'activate', phase: 'p01', command: ['wave', 'activate', 'p01'] });
  // A lock held by a live process (this test) is busy for the hook.
  writeFileSync(path.join(root, '.riff-data', 'write.lock'), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  for (const host of HOSTS) {
    const { output, ms, limitMs } = endTurn(root, host);
    assert.equal(held(host, output), null, host.name);
    assert.ok(ms < limitMs, `${host.name} answered in ${ms} ms`);
  }
  assert.equal(readState(root).stop_hook, undefined);
});
