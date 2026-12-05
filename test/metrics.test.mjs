import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CLI, REPOSITORY } from './helpers/cli.mjs';

// The frozen fixture logs are plain files; each case is copied into the state folder of a temporary project,
// so no state folder is kept in the repository.
const FIXTURES = path.join(REPOSITORY, 'test', 'fixtures', 'metrics');
const CASES = ['old-log', 'two-runs', 'open-run', 'mixed-log'];

function projects() {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'riff-metrics-test-')));
  for (const name of CASES) {
    const state = path.join(base, name, '.riff-data');
    mkdirSync(state, { recursive: true });
    cpSync(path.join(FIXTURES, name), state, { recursive: true });
  }
  mkdirSync(path.join(base, 'no-log'));
  return base;
}

function metrics(cwd, ...args) {
  // No reviewer or host stand-in is configured, and with project roots given the command needs no program
  // at all: an empty PATH leaves it nothing to start.
  const env = args.includes('--project-root') ? { ...process.env, PATH: '' } : process.env;
  const result = spawnSync(process.execPath, [CLI, 'metrics', ...args], { cwd, encoding: 'utf8', env });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

// Path, size and content hash of every file under a folder, to prove a command wrote nothing.
function snapshot(folder) {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const file = path.join(dir, name);
      if (statSync(file).isDirectory()) walk(file);
      else files.push(`${path.relative(folder, file)} ${createHash('sha256').update(readFileSync(file)).digest('hex')}`);
    }
  };
  walk(folder);
  return files;
}

const roots = CASES.flatMap((name) => ['--project-root', name]);

test('on the fixture logs the text and JSON outputs equal the expected files, with one block per project and a total', (t) => {
  const base = projects();
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const before = snapshot(base);
  assert.equal(metrics(base, ...roots), readFileSync(path.join(FIXTURES, 'expected.txt'), 'utf8'));
  assert.equal(metrics(base, ...roots, '--json'), readFileSync(path.join(FIXTURES, 'expected.json'), 'utf8'));
  // Nothing was written: no state, no lock, no event, every byte of the state folders unchanged.
  assert.deepEqual(snapshot(base), before);
});

test('figures the log cannot give are unknown, never 0', (t) => {
  const base = projects();
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const result = JSON.parse(metrics(base, ...roots, '--json'));
  const [oldLog, twoRuns, openRun, mixedLog] = result.projects;
  const cases = [
    ['old log without run events is one period run', oldLog.runs.map((run) => [run.id, run.bounded_by]), [[null, 'period']]],
    ['old log with review records but no review runs', [oldLog.runs[0].reviews, oldLog.runs[0].reviews_repeated_after_pass, oldLog.runs[0].dossier_reviews], [null, null, null]],
    ['a period run has no final report to look for', oldLog.runs[0].final_report, null],
    ['a review whose artifact is missing has no duration', twoRuns.runs[1].reviews.find((entry) => entry.reviewer === 'stand-in:model-a').median_seconds, null],
    ['old review records before the first review run, in a log that has review runs later', [mixedLog.runs[1].reviews, mixedLog.runs[1].reviews_repeated_after_pass, mixedLog.runs[1].dossier_reviews], [null, null, null]],
    ['a run of the same log whose review records match review runs', mixedLog.runs[0].reviews.map((entry) => [entry.type, entry.count]), [['functional', 1]]],
    ['a stop still waiting at the end of the log', openRun.runs[0].waiting_seconds, null],
    ['a run still open has no final report yet', openRun.runs[0].final_report, null],
    ['a run that finished without a final report', twoRuns.runs[1].final_report, false],
    ['an unknown figure stays unknown in the total', [result.total.waiting_seconds, result.total.reviews, result.total.runs_without_final_report], [null, null, null]],
  ];
  for (const [name, actual, expected] of cases) assert.deepEqual(actual, expected, name);
});

test('--since and --until select the period before runs are grouped', (t) => {
  const base = projects();
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const runsOf = (...args) => JSON.parse(metrics(base, ...args, '--json')).projects.map((project) => [project.log_found, project.runs.map((run) => `${run.id}/${run.bounded_by}`)]);
  const cases = [
    [['--project-root', 'two-runs'], [[true, ['R-0001/events', 'R-0002/events', 'null/period']]]],
    [['--project-root', 'two-runs', '--since', '2026-11-12'], [[true, ['R-0002/events']]]],
    [['--project-root', 'two-runs', '--until', '2026-11-10T08:30:00Z'], [[true, ['null/period']]]],
    [['--project-root', 'two-runs', '--since', '2026-11-10T10:00:00Z', '--until', '2026-11-11'], [[true, ['R-0001/events']]]],
    [['--project-root', 'old-log', '--since', '2026-12-01'], [[true, ['null/period']]]],
    [['--project-root', 'no-log'], [[false, []]]],
  ];
  for (const [args, expected] of cases) assert.deepEqual(runsOf(...args), expected, args.join(' '));
  const missing = JSON.parse(metrics(base, '--project-root', 'no-log', '--json')).total;
  assert.deepEqual([missing.stops, missing.questions, missing.phases_completed], [null, null, null], 'a project without a log has no figures, not zeros');
  const late = JSON.parse(metrics(base, '--project-root', 'two-runs', '--since', '2026-11-10T10:00:00Z', '--until', '2026-11-11', '--json')).projects[0].runs[0];
  assert.equal(late.final_report, true, 'a run that started before the period keeps its events up to run_finished');
  assert.match(spawnSync(process.execPath, [CLI, 'metrics', '--since', 'yesterday'], { cwd: base, encoding: 'utf8' }).stderr, /invalid date yesterday/);
});

test('the metrics modules import nothing that reaches a model, a host or the network', () => {
  for (const file of ['riff/lib/metrics.mjs', 'riff/lib/commands/metrics.mjs']) {
    const imports = [...readFileSync(path.join(REPOSITORY, file), 'utf8').matchAll(/^import .* from '([^']+)';$/gm)].map((match) => match[1]);
    const reaching = imports.filter((name) => /^node:(https?|http2|net|tls|dgram|child_process)$|review|hosts|lock|events\.mjs|state\.mjs/.test(name));
    assert.deepEqual(reaching, [], file);
  }
});

test('the command reads the log of this repository and prints its figures as JSON', () => {
  const result = JSON.parse(metrics(REPOSITORY, '--json'));
  assert.equal(result.projects.length, 1);
  assert.ok(Array.isArray(result.projects[0].runs));
  assert.equal(typeof result.total, 'object');
});
