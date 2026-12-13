// The limits and refusals of `node test/e2e/real-run.mjs`, with stand-in host CLIs: it is never run for real here.
// Every host binary on PATH is a stand-in (or a stub that fails like a missing binary) placed before the system
// folders, so no real host is reached; HOME and the temporary folder are the test's own.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { hostIntegrations } from '../helpers/hosts.mjs';
import { FAKE } from '../helpers/reviewers.mjs';

const SCRIPT = fileURLToPath(new URL('./real-run.mjs', import.meta.url));
const HOSTS = await Promise.all(hostIntegrations().filter((host) => host.files.agents).map(async (host) => ({ name: host.name, module: await import(host.files.agents) })));
const [CURRENT, OTHER] = HOSTS;
const dirs = [];
test.after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

// The stand-in reviewers of the helpers, with a wildcard behavior, an unreachable service and a reported cost (on
// standard error, so the output each runner parses stays as it is).
const STANDIN = FAKE
  .replace("const behavior = plan[via + ':' + model] || 'pass';", `const behavior = plan[via + ':' + model] || plan['*'] || 'pass';
if (behavior === 'unreachable') { console.error('error: stream disconnected before completion: error sending request: could not resolve host'); process.exit(1); }
if (plan.cost) console.error(JSON.stringify({ total_cost_usd: plan.cost }));`);
assert.notEqual(STANDIN, FAKE);

const missing = (name) => `#!/bin/sh\necho "${name}: not installed (stand-in)" >&2\nexit 127\n`;

// A scratch folder with its own HOME and temporary folder, and a bin folder where each host is either the
// stand-in reviewer CLI or missing.
function machine({ installed, plan = {} }) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'riff-real-run-test-')));
  dirs.push(dir);
  const bin = path.join(dir, 'bin');
  for (const sub of ['bin', 'home', 'tmp']) mkdirSync(path.join(dir, sub));
  for (const { name } of HOSTS) writeFileSync(path.join(bin, name), installed ? STANDIN : missing(name), { mode: 0o755 });
  // The default reviewer CLI is not a host: it is there whenever the hosts are.
  writeFileSync(path.join(bin, 'agy'), installed ? STANDIN : missing('agy'), { mode: 0o755 });
  writeFileSync(path.join(bin, 'fake-plan.json'), JSON.stringify(plan));
  return dir;
}

function realRun(dir, args, session = CURRENT.module.SESSION_ENV) {
  const prefixes = HOSTS.map((host) => host.name.toUpperCase());
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('RIFF_') && !key.startsWith('GIT_') && !prefixes.some((prefix) => key.startsWith(prefix))));
  Object.assign(env, session, { PATH: `${path.join(dir, 'bin')}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}/usr/bin${path.delimiter}/bin`, HOME: path.join(dir, 'home'), TMPDIR: path.join(dir, 'tmp') });
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, ...args], { env, encoding: 'utf8' }, (error, stdout, stderr) => resolve({ status: error ? error.code : 0, stdout, stderr }));
  });
}

const reviewCalls = (dir) => {
  const file = path.join(dir, 'bin', 'fake-calls.log');
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((line) => line.includes('prompt-ok')) : [];
};

test('the hosts come from the host integrations', () => {
  assert.ok(OTHER, 'a real run needs a second host integration');
});

test('real-run.mjs refuses, stops at its limits and says why, with stand-in hosts', async () => {
  const CASES = [
    { label: 'no other host installed', machine: { installed: false }, args: ['--max-usd', '5'], status: 0, out: new RegExp(`not run: not installed: ${OTHER.name} \\(`), calls: 0 },
    { label: 'the other host cannot be reached', machine: { installed: true, plan: { '*': 'unreachable' } }, args: ['--max-usd', '5'], status: 0, out: /not run: can't be reached: its CLI could not reach its service/, calls: 1 },
    { label: 'the other host is out of quota', machine: { installed: true, plan: { '*': 'quota' } }, args: ['--max-usd', '5'], status: 0, out: /not run: out of quota: its CLI says its quota is used up/, calls: 1 },
    // The first review reports 1.5 USD: the next model call is refused before the CLI starts.
    { label: 'the spending limit is checked before each model call', machine: { installed: true, plan: { cost: 1.5 } }, args: ['--max-usd', '1'], status: 0, out: /a limit of the run was reached: spending limit reached \(1\.5000 of 1 USD\)/, calls: 1, cost: /Cost: 1\.5000 USD of at most 1 USD, as reported by the CLI; 1 model call/ },
    { label: 'the call limit holds when a CLI reports no cost', machine: { installed: true }, args: ['--max-usd', '1', '--max-calls', '1'], status: 0, out: /call limit reached \(1 of 1 model calls\)/, calls: 1, cost: /Cost: not reported by the CLI \(1 model call\(s\) of at most 1; --max-usd 1 could not be applied\)/ },
    { label: 'a run that passes, driven by riff next to the final report', machine: { installed: true, plan: { cost: 0.01 } }, args: ['--max-usd', '5'], status: 0, out: /Real run on another host: pass: final report written; 2 phases completed/, calls: 3, cost: /Cost: 0\.0300 USD of at most 5 USD, as reported by the CLI; 3 model call/ },
  ];
  const results = await Promise.all(CASES.map(async (entry) => {
    const dir = machine(entry.machine);
    const log = path.join(dir, 'tmp', 'real-run.log');
    return { entry, dir, log, ...(await realRun(dir, ['--other-host', ...entry.args, '--log', log])) };
  }));
  for (const { entry, dir, log, status, stdout, stderr } of results) {
    const text = `${entry.label}\n${stdout}${stderr}`;
    assert.equal(status, entry.status, text);
    assert.match(stdout, entry.out, text);
    assert.equal(reviewCalls(dir).length, entry.calls, `${text}\n${reviewCalls(dir).join('\n')}`);
    // The log is where it says, and holds the lines for the support matrix.
    assert.match(stdout, new RegExp(`^Log: ${log.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'), text);
    assert.match(readFileSync(log, 'utf8'), /^- Result: /m, text);
    for (const line of ['Date: \\d{4}-\\d{2}-\\d{2}', `Host: ${entry.machine.installed ? `${OTHER.name} \\(` : OTHER.name}`, 'Result: ', 'Cost: ']) assert.match(stdout, new RegExp(`^- ${line}`, 'm'), text);
    if (entry.cost) assert.match(stdout, entry.cost, text);
    // The scratch folder is gone; nothing was written to the home it was given.
    assert.deepEqual(readdirSync(path.join(dir, 'tmp')).filter((name) => name !== 'real-run.log'), [], text);
    assert.deepEqual(readdirSync(path.join(dir, 'home')), [], text);
  }
  const passed = results.at(-1);
  assert.match(passed.stdout, /^- Reviewers: \S+/m);
  assert.match(passed.stdout, /riff deferred resolve ID --evidence .* --status pass/);
  assert.match(readFileSync(passed.log, 'utf8'), /"action":"final-report"/);
});

test('real-run.mjs refuses a call without its limits or outside a host session', async () => {
  const dir = machine({ installed: true });
  const cases = [
    [['--max-usd', '5'], /--other-host is required/],
    [['--other-host'], /--max-usd must be a positive amount/],
    [['--other-host', '--max-usd', '0'], /--max-usd must be a positive amount/],
    [['--other-host', '--max-usd', '5', '--max-calls', '0'], /--max-calls must be a whole number/],
  ];
  for (const [args, message] of cases) {
    const result = await realRun(dir, args);
    assert.equal(result.status, 2, args.join(' '));
    assert.match(result.stderr, message);
  }
  const outside = await realRun(dir, ['--other-host', '--max-usd', '5'], {});
  assert.equal(outside.status, 2);
  assert.match(outside.stderr, /no host integration recognizes this environment/);
  assert.equal(reviewCalls(dir).length, 0);
});
