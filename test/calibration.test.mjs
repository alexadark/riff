import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const RUN = fileURLToPath(new URL('./calibration/run.mjs', import.meta.url));
const STAND_IN = fileURLToPath(new URL('./calibration/stand-in.mjs', import.meta.url));
const { loadCases } = await import('./calibration/run.mjs');

// The environment of this test run may come from a Git hook or an agent session.
const cleanEnv = (extra = {}) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), ...extra });

function calibrate(args, { cwd = process.cwd(), env = {} } = {}) {
  const result = spawnSync(process.execPath, [RUN, ...args], { cwd, encoding: 'utf8', env: cleanEnv(env) });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

// A project folder whose configuration names a stand-in reviewer for the functional role, and a record file.
function launchFolder(t, plan = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'riff-calibration-test-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, '.riff-data'));
  const profile = { via: 'command', model: 'stand-in-reviewer', family: 'stand-in', argv: [process.execPath, STAND_IN, '--plan', JSON.stringify(plan)] };
  writeFileSync(path.join(root, '.riff-data', 'config.json'), JSON.stringify({ reviewers: { roles: { functional: [profile] } } }));
  const record = path.join(root, 'calibration.md');
  writeFileSync(record, '# Calibration\n\n## Runs\n\nNo real run is recorded yet.\n');
  return { root, record };
}

test('the bench holds two planted cases per level and one clean control, each with its contract and expected finding', () => {
  const cases = loadCases();
  const levels = cases.map((entry) => entry.expected?.level ?? 'control').sort();
  assert.deepEqual(levels, ['HIGH', 'HIGH', 'LOW', 'LOW', 'MEDIUM', 'MEDIUM', 'control']);
  for (const entry of cases) {
    assert.ok(entry.done_when.length > 0, `${entry.id} has done_when lines`);
    if (entry.expected) assert.ok(entry.files.candidate.includes(entry.expected.file) || entry.files.base.includes(entry.expected.file), `${entry.id} expects a finding in one of its files`);
  }
});

test('the dry mode plays every case through the review chain and classifies what the stand-in reports', () => {
  const exact = calibrate(['--dry']);
  assert.equal(exact.status, 0, exact.out);
  assert.equal((exact.out.match(/\| found at planted level \|/g) ?? []).length, 6, exact.out);
  assert.match(exact.out, /Clean control \(control-clean\): no findings/);
  assert.match(exact.out, /Seven cases aren't enough to state a rate/);

  const mixed = calibrate(['--dry'], { env: { CALIBRATION_STAND_IN: JSON.stringify({ 'high-unmet': 'other', 'low-wrong-option': 'miss', 'control-clean': 'noise' }) } });
  assert.equal(mixed.status, 0, mixed.out);
  assert.match(mixed.out, /\| high-unmet \| HIGH \| src\/cart\.js \| found at another level \(MEDIUM\) \|/);
  assert.match(mixed.out, /\| low-wrong-option \| LOW \| src\/export\.js \| missed \|/);
  assert.match(mixed.out, /Clean control \(control-clean\): 1 finding\n- LOW: /);
});

test('a real run refuses to start without its role and both limits', () => {
  for (const args of [['--max-calls', '7', '--max-usd', '10'], ['--role', 'functional', '--max-usd', '10'], ['--role', 'functional', '--max-calls', '7']]) {
    const result = calibrate(args);
    assert.equal(result.status, 1, result.out);
    assert.match(result.out, /--role, --max-calls and --max-usd/);
  }
});

test('a real run reads the functional profile of the launch folder, stops at the call limit and records the run', (t) => {
  const { root, record } = launchFolder(t);
  const result = calibrate(['--role', 'functional', '--max-calls', '3', '--max-usd', '10', '--record', record], { cwd: root });
  assert.equal(result.status, 0, result.out);
  assert.match(result.out, /Reviewer profile: command:stand-in-reviewer@medium, from reviewers\.roles\.functional; at most 3 calls and 10 USD/);
  assert.ok(result.out.indexOf('Reviewer profile:') < result.out.indexOf('| Case |'), 'the profile is printed before the calls');
  const text = readFileSync(record, 'utf8');
  assert.doesNotMatch(text, /No real run is recorded yet/);
  assert.match(text, /### Run of \d{4}-\d{2}-\d{2}/);
  assert.match(text, /Stopped: call limit reached/);
  assert.equal((text.match(/\| not reviewed: call limit reached \|/g) ?? []).length, 3, text);
  assert.match(text, /Clean control \(control-clean\): not reviewed: call limit reached/);
  assert.match(text, /Cost: cost not reported by the reviewer CLI/);
  assert.match(text, /Seven cases aren't enough to state a rate/);
});

test('a reviewer CLI that reports its cost is isolated, capped per call and stopped at the spending limit', (t) => {
  const { root, record } = launchFolder(t);
  writeFileSync(path.join(root, '.riff-data', 'config.json'), JSON.stringify({ reviewers: { roles: { functional: [{ via: 'claude', model: 'stand-in-model' }] } } }));
  // Stand-in for the reviewer CLI: answers through the stand-in reviewer, reports 4 USD per call and logs its arguments.
  const bin = path.join(root, 'reviewer-cli');
  writeFileSync(bin, `#!${process.execPath}
const { appendFileSync, readFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('0.0.0 (stand-in)'); process.exit(0); }
appendFileSync(${JSON.stringify(path.join(root, 'argv.log'))}, JSON.stringify(args) + '\\n');
const answer = spawnSync(process.execPath, [${JSON.stringify(STAND_IN)}], { input: readFileSync(0), encoding: 'utf8' });
console.log(JSON.stringify({ is_error: false, structured_output: JSON.parse(answer.stdout), total_cost_usd: 4, modelUsage: {} }));
`, { mode: 0o755 });
  const result = calibrate(['--role', 'functional', '--max-calls', '7', '--max-usd', '10', '--record', record], { cwd: root, env: { RIFF_REVIEW_CLAUDE_BIN: bin } });
  assert.equal(result.status, 0, result.out);
  const calls = readFileSync(path.join(root, 'argv.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map((args) => args[args.indexOf('--max-budget-usd') + 1]), ['10.0000', '6.0000', '2.0000']);
  assert.ok(calls.every((args) => args[args.indexOf('--setting-sources') + 1] === 'project,local'));
  const text = readFileSync(record, 'utf8');
  assert.match(text, /Stopped: spending limit reached/);
  assert.match(text, /Cost: 12\.0000 USD of at most 10 USD, as reported by the reviewer CLI/);
});

test('a malformed answer and its retry are two calls, each capped by the spending left in the ledger', (t) => {
  // Stand-in for the reviewer CLI: its first review answer is malformed, every later one valid; each reports 4 USD.
  const runWith = (maxCalls) => {
    const { root, record } = launchFolder(t);
    writeFileSync(path.join(root, '.riff-data', 'config.json'), JSON.stringify({ reviewers: { roles: { functional: [{ via: 'claude', model: 'stand-in-model' }] } } }));
    const bin = path.join(root, 'reviewer-cli');
    const log = path.join(root, 'argv.log');
    writeFileSync(bin, `#!${process.execPath}
const { appendFileSync, existsSync, readFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('0.0.0 (stand-in)'); process.exit(0); }
const first = !existsSync(${JSON.stringify(log)});
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
const answer = spawnSync(process.execPath, [${JSON.stringify(STAND_IN)}], { input: readFileSync(0), encoding: 'utf8' });
console.log(JSON.stringify({ is_error: false, structured_output: first ? { malformed: true } : JSON.parse(answer.stdout), total_cost_usd: 4, modelUsage: {} }));
`, { mode: 0o755 });
    const result = calibrate(['--role', 'functional', '--max-calls', String(maxCalls), '--max-usd', '10', '--record', record], { cwd: root, env: { RIFF_REVIEW_CLAUDE_BIN: bin } });
    assert.equal(result.status, 0, result.out);
    const calls = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    return { caps: calls.map((args) => args[args.indexOf('--max-budget-usd') + 1]), text: readFileSync(record, 'utf8') };
  };
  // The retry of the first case gets the 6 USD left, not the 10 USD the case started with, and counts as a call.
  const two = runWith(2);
  assert.deepEqual(two.caps, ['10.0000', '6.0000']);
  assert.match(two.text, /Calls: 2 of at most 2\./);
  assert.match(two.text, /Stopped: call limit reached/);
  assert.match(two.text, /\| high-\w+ \| HIGH \| [^|]+ \| found at planted level \|/);
  // With one call allowed, the retry is refused instead of making a second call.
  const one = runWith(1);
  assert.deepEqual(one.caps, ['10.0000']);
  assert.match(one.text, /Reason: call limit reached/);
});

test('on a declared reviewer command, the retry of a malformed answer counts as a call and stops at the call limit', (t) => {
  // Declared stand-in: logs each invocation, answers malformed the first time and through the stand-in reviewer after.
  const runWith = (maxCalls) => {
    const { root, record } = launchFolder(t);
    const log = path.join(root, 'calls.log');
    const script = path.join(root, 'reviewer.cjs');
    writeFileSync(script, `const { appendFileSync, existsSync, readFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const first = !existsSync(${JSON.stringify(log)});
appendFileSync(${JSON.stringify(log)}, 'call\\n');
const answer = spawnSync(process.execPath, [${JSON.stringify(STAND_IN)}], { input: readFileSync(0), encoding: 'utf8' });
process.stdout.write(first ? 'not a verdict\\n' : answer.stdout);
`);
    const profile = { via: 'command', model: 'stand-in-reviewer', family: 'stand-in', argv: [process.execPath, script] };
    writeFileSync(path.join(root, '.riff-data', 'config.json'), JSON.stringify({ reviewers: { roles: { functional: [profile] } } }));
    const result = calibrate(['--role', 'functional', '--max-calls', String(maxCalls), '--max-usd', '10', '--record', record], { cwd: root });
    assert.equal(result.status, 0, result.out);
    return { invocations: readFileSync(log, 'utf8').trim().split('\n').length, text: readFileSync(record, 'utf8') };
  };
  const one = runWith(1);
  assert.equal(one.invocations, 1, 'the retry past the limit is refused before the reviewer starts');
  assert.match(one.text, /Reason: call limit reached/);
  const two = runWith(2);
  assert.equal(two.invocations, 2);
  assert.match(two.text, /Calls: 2 of at most 2\./);
  assert.match(two.text, /Stopped: call limit reached/);
});

test('a reviewer out of quota exits 0 and the record says the run did not happen and why', (t) => {
  const { root, record } = launchFolder(t, { '*': 'quota' });
  const result = calibrate(['--role', 'functional', '--max-calls', '7', '--max-usd', '10', '--record', record], { cwd: root });
  assert.equal(result.status, 0, result.out);
  const text = readFileSync(record, 'utf8');
  assert.match(text, /### Run of \d{4}-\d{2}-\d{2}: did not run/);
  assert.match(text, /Reason: .*quota/);
});
