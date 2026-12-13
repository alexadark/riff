import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { readState } from '../riff/lib/core/state.mjs';
import { checkTerminalPhaseEvidence, improvementPassMissing } from '../riff/lib/gates.mjs';
import { decide, nextAction } from '../riff/lib/pilot/index.mjs';
import { listJobs } from '../riff/lib/run.mjs';
import { execute, riff, setupProject } from './fixtures/twelve-phases/driver.mjs';
import { areas, baseEnv, cleanup, cli, FAKE, fixture, git, ok, record, validatedCandidate, write } from './helpers/reviewers.mjs';

const SELF = fileURLToPath(import.meta.url);
const SCENARIO = process.argv.includes('--scenario') ? process.argv[process.argv.indexOf('--scenario') + 1] : null;

// ---------- Stand-ins ----------

const finding = (severity, title) => ({ severity, title, location: 'src/file.txt:1', evidence: 'Seen in the diff.', recommendation: 'Fix it.' });

// The stand-in reviewers of the helpers, slowed down and steerable from files of the fixture home:
// fake-delay.json `{ ms }` slows every review; a `gate-<type>-<phase>.closed` file holds that review until a
// matching `.open` file exists; fake-failing.json gives the findings of successive reviews of `<type>:<phase>`.
const STANDIN = FAKE.replace("const body = behavior === 'invalid'", `const extra = (name) => { try { return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { return {}; } };
const reviewed = (prompt.match(/^Phase (\\S+):/m) || [])[1];
const reviewType = (prompt.match(/Review type: (\\w+)/) || [])[1];
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
if (extra('fake-delay.json').ms) pause(extra('fake-delay.json').ms);
const gate = path.join(dir, 'gate-' + reviewType + '-' + reviewed);
if (fs.existsSync(gate + '.closed')) for (let waited = 0; waited < 60000 && !fs.existsSync(gate + '.open'); waited += 25) pause(25);
const failRounds = reviewed ? extra('fake-failing.json')[reviewType + ':' + reviewed] : null;
if (failRounds) {
  const counter = path.join(dir, 'fake-round-' + reviewType + '-' + reviewed);
  const seen = fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0;
  fs.writeFileSync(counter, String(seen + 1));
  verdicts.pass = { status: 'fail', summary: 'Fake reviewer found blocking findings.', evidence: ['Read the staged diff.'], findings: failRounds[Math.min(seen, failRounds.length - 1)] };
}
const body = behavior === 'invalid'`);

function standIns(root, { delayMs = 0, failing = {} } = {}) {
  for (const via of ['codex', 'claude', 'opencode', 'agy']) writeFileSync(path.join(root, `.fixture-home/fake-${via}`), STANDIN);
  writeFileSync(path.join(root, '.fixture-home/fake-delay.json'), JSON.stringify({ ms: delayMs }));
  writeFileSync(path.join(root, '.fixture-home/fake-failing.json'), JSON.stringify(failing));
}

const commitAll = (root, message, ...files) => {
  git(root, 'add', '--', ...files);
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message);
};

function backgroundContract(root) {
  write(root, 'docs/specs/run-contract.json', `${JSON.stringify({ version: 1, review_mode: 'background' }, null, 2)}\n`);
  commitAll(root, 'Run contract', 'docs/specs/run-contract.json');
}

const rawPhases = (root) => YAML.parse(readFileSync(path.join(root, 'ROADMAP.yaml'), 'utf8')).phases;
const events = (root) => readFileSync(path.join(root, '.riff-data', 'events.ndjson'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
const receipt = (root, phase, type = 'functional') => JSON.parse(readFileSync(path.join(root, '.riff-data', 'receipts', `${phase}-${type}.json`), 'utf8'));

// What the agent does besides the fixture driver's own steps: it builds a generated correction phase in the files
// of the phase it corrects, and validates a phase whose verify lines could not fail before the work with the reason
// the pilot asks for.
function step(root, action) {
  const generated = rawPhases(root).find((phase) => phase.id === action.phase && phase.generated === true);
  if (action.action === 'build' && action.command === null && generated) {
    writeFileSync(path.join(root, generated.owns[0]), `${generated.corrects} corrected\n`);
    git(root, 'add', '--', generated.owns[0]);
    return;
  }
  if (action.action === 'validate' && action.command === null) {
    const paths = action.reason.match(/--paths (\[[^\]]*\])/)[1];
    riff(root, 'wave', 'validate', action.phase, '--run', '--paths', paths, '--already-green', 'The correction keeps the checks of the phase it corrects');
    return;
  }
  execute(root, action);
}

// Asks the pilot and executes each action until `until(action)` holds (that action is returned unexecuted), or until
// `final-report` or `stop`. The same action twice in a row is a loop.
function drive(root, actions, until = () => false) {
  const saved = { ...process.env };
  Object.assign(process.env, baseEnv(root));
  try {
    while (actions.length < 500) {
      const action = nextAction(root);
      if (JSON.stringify(action) === JSON.stringify(actions.at(-1))) throw new Error(`the pilot repeated ${JSON.stringify(action)}`);
      actions.push(action);
      if (until(action) || ['final-report', 'stop'].includes(action.action)) return action;
      step(root, action);
    }
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
  throw new Error(`no end after 500 actions; last: ${JSON.stringify(actions.at(-1))}`);
}

// A scenario never leaves a detached process behind: every gate opens and every job of the project ends.
function settle(root) {
  for (const name of ['functional-a', 'functional-p08']) writeFileSync(path.join(root, `.fixture-home/gate-${name}.open`), '');
  const until = Date.now() + 60_000;
  while (listJobs(root).some((job) => job.status === 'running') && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
}

// ---------- Scenario 1: the twelve-phase fixture with slow reviewers and one planted failure ----------

function twelvePhases() {
  const root = setupProject();
  try {
    const original = readFileSync(path.join(root, 'ROADMAP.yaml'), 'utf8');
    standIns(root, { delayMs: 1000, failing: { 'functional:p08': [[finding('HIGH', 'The note of p08 lacks its date')]] } });
    backgroundContract(root);
    const actions = [];
    const last = drive(root, actions);
    const finished = last.action === 'final-report' ? cli(root, {}, ...last.command) : null;
    const metrics = JSON.parse(riff(root, 'metrics', '--json'));
    const state = readState(root);
    const receipts = Object.fromEntries(state.phases.filter((phase) => phase.status === 'completed').map((phase) => [phase.id, receipt(root, phase.id)]));
    return { actions, original, roadmap: readFileSync(path.join(root, 'ROADMAP.yaml'), 'utf8'), finished, metrics, state, receipts, events: events(root) };
  } finally { settle(root); }
}

// ---------- Scenario 2: a review still pending when every phase is completed, in a reviewed dossier ----------

const TWO_PHASES = `# Two phases, b after a.
version: 1
project:
  name: Two phases
  objective: Reviews that run in the background
phases:
  - id: a
    title: Add a
    outcome: src/a.txt holds the a note
    priority: P1
    depends_on: []
    owns: [src/a.txt]
    done_when:
      - src/a.txt exists and names a
    verify:
      - test -f src/a.txt
  - id: b
    title: Add b
    outcome: src/b.txt holds the b note
    priority: P2
    depends_on: [a]
    owns: [src/b.txt]
    done_when:
      - src/b.txt exists and names b
    verify:
      - test -f src/b.txt
`;

function twoPhases() {
  const root = setupProject();
  const out = {};
  try {
    writeFileSync(path.join(root, 'ROADMAP.yaml'), TWO_PHASES);
    write(root, 'docs/specs/readiness.json', { version: 1, areas: Object.fromEntries(areas.map((area) => [area, { files: ['PROJECT.md'] }])) });
    commitAll(root, 'Two phases and a dossier', 'ROADMAP.yaml', 'docs/specs/readiness.json');
    riff(root, 'wave', 'sync');
    standIns(root, { failing: { 'functional:a': [[finding('HIGH', 'The note of a lacks its author')]] } });
    writeFileSync(path.join(root, '.fixture-home/gate-functional-a.closed'), '');
    backgroundContract(root);
    riff(root, 'discovery', 'snapshot');
    const dossier = JSON.parse(riff(root, 'review', 'run', '--type', 'discovery'));
    assert.equal(record(root, dossier.record).status, 0);
    const actions = [];
    const wait = drive(root, actions, (action) => action.action === 'wait');
    out.actions = [...actions];
    out.pendingCheck = cli(root, {}, 'finish', '--check').text;
    out.pendingMark = readState(root).phases.find((phase) => phase.id === 'a').reviewPending ?? null;
    out.preCommit = events(root).filter((entry) => entry.type === 'git_pre_commit').map((entry) => ({ phase: entry.phase, reviewPending: entry.reviewPending ?? null }));
    // The gate opens only once the wait has started, so the run really waits on the background job.
    const gate = path.join(root, '.fixture-home/gate-functional-a.open');
    spawn(process.execPath, ['-e', `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(gate)}, ''), 800)`], { stdio: 'ignore' });
    step(root, wait);
    const recordAction = drive(root, actions, (action) => action.action === 'record');
    out.record = recordAction;
    step(root, recordAction);
    out.roadmapAfterRecord = readFileSync(path.join(root, 'ROADMAP.yaml'), 'utf8');
    out.dossierAfterCorrection = cli(root, {}, 'discovery', 'check').status;
    out.failedCheck = cli(root, {}, 'finish', '--check').text;
    let terminal = null;
    try { checkTerminalPhaseEvidence(root, readState(root)); } catch (error) { terminal = error.message; }
    out.terminal = terminal;
    writeFileSync(path.join(root, 'ROADMAP.yaml'), `${out.roadmapAfterRecord}# A note added by hand.\n`);
    out.dossierAfterOtherEdit = cli(root, {}, 'discovery', 'check').text;
    writeFileSync(path.join(root, 'ROADMAP.yaml'), out.roadmapAfterRecord);
    const last = drive(root, actions);
    out.last = last;
    out.allActions = actions;
    out.finished = last.action === 'final-report' ? cli(root, {}, ...last.command) : null;
    out.events = events(root);
    return out;
  } finally { settle(root); }
}

// Runs a scenario in a child process, so that the two proceed side by side. The child gets a clean environment:
// no job or session variable of the process that runs the suite.
function inChild(name) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^RIFF_/.test(key)));
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [SELF, '--scenario', name], { env, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${error.message}\n${stderr}`));
      else resolve(JSON.parse(stdout));
    });
  });
}

if (SCENARIO) {
  try { process.stdout.write(JSON.stringify({ twelve: twelvePhases, two: twoPhases }[SCENARIO]())); }
  finally { cleanup(); }
} else {
  test.after(cleanup);

  // ---------- The transition table, from facts built by hand ----------

  const BASE = 'b'.repeat(40);
  const STAGED = 'c'.repeat(40);
  const OPEN_RUN = { current: { id: 'R-0001', driver: null, heartbeat_at: null }, last_id: 1 };
  const phase = (id, extra = {}) => ({ id, title: id, priority: 'P1', status: 'ready', depends_on: [], owns: [`src/${id}.txt`], done_when: [`${id} works`], verify: [`test -f src/${id}.txt`], sensitive: false, ...extra });
  const review = (extra = {}) => ({ valid: false, pending: false, failedOnStaged: false, failedRounds: 0, ...extra });
  const facts = ({ phases, active = {}, ...over }) => ({
    errors: [], stateDir: '.riff-data',
    state: { version: 1, phases, activeWave: Object.keys(active).length ? { phase: Object.keys(active)[0] } : null, runs: OPEN_RUN, lastValidation: null, deferred: [] },
    roadmap: { changed: false, refused: null, generatedStaged: [] }, contract: null, discovery: { enrolled: false, error: null },
    access: { state: 'unknown', missing: [] }, driver: null, jobs: [], lostReviews: [],
    git: { head: 'base-commit', headTree: BASE, staged: STAGED, unstaged: [] }, maxFailedRounds: 2,
    phases: active, pendingIntegration: [], end: null, ...over,
  });
  const validated = ({ background, sensitive = false, functional = {} }) => facts({
    phases: [phase('a', { status: 'active', baseCommit: 'base-commit', expectRed: { red: ['test -f src/a.txt'] }, sensitive }), phase('b', { depends_on: ['a'] })],
    active: { a: {
      baseTree: BASE, changed: ['src/a.txt'], verify: { commands: 1, neverRed: [] }, validation: { exact: true, valid: true },
      reviews: { functional: review(functional), security: review() }, stagedProof: null, headProof: 'validation', retryAt: null, improvementNeeded: false, background,
    } },
  });
  const job = (extra = {}) => ({ id: 'job-1', kind: 'review', phases: ['a'], types: ['functional'], status: 'running', startedAt: '2026-12-05T10:00:00.000Z', background: true, recorded: true, record: null, ...extra });
  const done = facts({ phases: [phase('a', { status: 'completed', commit: 'head-commit', reviewPending: { types: ['functional'], tree: BASE } }), phase('b', { status: 'completed', commit: 'head-commit' })], git: { head: 'head-commit', headTree: BASE, staged: BASE, unstaged: [] } });

  const CASES = [
    ['with review_mode blocking the review runs and is waited for, as before', validated({ background: false }), { row: 'T-13', action: 'review', command: ['review', 'run', '--type', 'functional', '--phase', 'a'] }],
    ['with review_mode background the review starts detached', validated({ background: true }), { row: 'T-13', action: 'review-detached', command: ['review', 'run', '--type', 'functional', '--phase', 'a', '--detach'], reason: /background/ }],
    ['the security review of a sensitive phase stays blocking', validated({ background: false, sensitive: true }), { row: 'T-13', action: 'review', command: ['review', 'run', '--type', 'functional,security', '--phase', 'a'] }],
    ['once started, the pending review lets the candidate be committed', validated({ background: true, functional: { pending: true } }), { row: 'T-16', action: 'commit', command: null }],
    ['a background review still running holds nothing while another phase is ready', facts({ phases: [phase('a', { status: 'completed', commit: 'head-commit' }), phase('b')], jobs: [job()] }), { row: 'T-09', action: 'activate', phase: 'b' }],
    ['with nothing else to do the run waits for it', { ...done, jobs: [job()] }, { row: 'T-03', action: 'wait', command: ['finish', '--wait-reviews'] }],
    ['its verdict is recorded once no phase is active', facts({ ...done, state: done.state, git: done.git, jobs: [job({ status: 'finished', recorded: false, record: { phase: 'a', type: 'functional', text: 'riff wave review a', argv: ['wave', 'complete', 'a', '--review', '.riff-data/reviews/functional-x.json'] } })] }), { row: 'T-04', action: 'record', command: ['wave', 'complete', 'a', '--review', '.riff-data/reviews/functional-x.json'] }],
    ['a staged correction phase is committed before anything is activated', facts({ phases: [phase('a', { status: 'completed', commit: 'head-commit' }), phase('a-fix', { depends_on: ['a'] })], roadmap: { changed: false, refused: null, generatedStaged: ['a-fix'] } }), { row: 'T-05', action: 'commit', phase: 'a-fix', command: null, reason: /ROADMAP\.yaml/ }],
    ['a pending review whose job is gone stops without a guess', facts({ ...done, state: done.state, git: done.git, lostReviews: [{ phase: 'a', types: ['functional'] }] }), { row: 'T-04', action: 'stop', reason: /a.*ended without a verdict/ }],
  ];

  test('a wave command waits for a short state write of another process instead of failing as busy', async () => {
    const root = setupProject();
    {
      // A live process holds the lock for a moment, as a background review does when it ends.
      const lock = path.join(root, '.riff-data', 'write.lock');
      const holder = spawn(process.execPath, ['-e', `const fs = require('node:fs'); fs.writeFileSync(${JSON.stringify(lock)}, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { flag: 'wx' }); process.stdout.write('held'); setTimeout(() => fs.unlinkSync(${JSON.stringify(lock)}), 1200);`]);
      await new Promise((resolve) => { holder.stdout.once('data', resolve); });
      assert.match(riff(root, 'wave', 'select'), /p01/);
      await new Promise((resolve) => { holder.once('exit', resolve); });
    }
  });

  test('the table starts background reviews detached, moves on to the commit, and waits only when nothing else is ready', () => {
    for (const [label, input, expected] of CASES) {
      const result = decide(input);
      for (const [key, value] of Object.entries(expected)) {
        if (value instanceof RegExp) assert.match(result[key], value, label);
        else assert.deepEqual(result[key], value, `${label}: ${key} (${JSON.stringify(result)})`);
      }
    }
  });

  // A stand-in that reports what it reads in the folder the reviewer works in (`-C` for the second host's CLI, else
  // its working directory), after the test lets it go: the tracked README.md, whether Git answers there, whether the
  // RIFF link is there and what Git shows as staged.
  const SNAPSHOT_READER = FAKE.replace("const body = behavior === 'invalid'", `const workdir = args.includes('-C') ? args[args.indexOf('-C') + 1] : process.cwd();
fs.writeFileSync(path.join(dir, 'snapshot-workdir'), workdir);
for (let waited = 0; waited < 60000 && !fs.existsSync(path.join(dir, 'snapshot-gate.open')); waited += 25) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
const gitIn = (...words) => { try { return require('node:child_process').execFileSync('git', words, { cwd: workdir, encoding: 'utf8' }).trim(); } catch { return 'no-git'; } };
verdicts.pass = { ...verdicts.pass, summary: 'README reads ' + fs.readFileSync(path.join(workdir, 'README.md'), 'utf8').trim() + '; git ' + gitIn('rev-parse', '--is-inside-work-tree') + '; staged ' + gitIn('diff', '--cached', '--name-only') + '; link ' + fs.existsSync(path.join(workdir, '.riff-cli', 'bin', 'riff.mjs')) };
const body = behavior === 'invalid'`);

  test('a detached review reads a snapshot of its candidate that later changes to the checkout never reach, removed when it ends', () => {
    const root = fixture();
    for (const via of ['codex', 'claude', 'opencode', 'agy']) writeFileSync(path.join(root, `.fixture-home/fake-${via}`), SNAPSHOT_READER);
    validatedCandidate(root);
    const status = git(root, 'status', '--porcelain');
    const started = JSON.parse(ok(root, 'review', 'run', '--type', 'functional', '--phase', 'a', '--detach'));
    assert.equal(started.status, 'started', JSON.stringify(started));
    // The next phase changes the tracked file in the checkout while the review still runs.
    writeFileSync(path.join(root, 'README.md'), 'later\n');
    git(root, 'add', '--', 'README.md');
    const workdirFile = path.join(root, '.fixture-home/snapshot-workdir');
    for (let waited = 0; waited < 30_000 && !existsSync(workdirFile); waited += 25) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    const workdir = readFileSync(workdirFile, 'utf8');
    assert.notEqual(realpathSync(workdir), realpathSync(root));
    assert.ok(!realpathSync(workdir).startsWith(`${realpathSync(root)}${path.sep}`), 'the snapshot lives outside the checkout');
    assert.equal(git(root, 'worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')).length, 2);
    assert.doesNotMatch(ok(root, 'worktree', 'sweep', '--dry-run'), /snapshot/, 'the sweep ignores a live snapshot');
    writeFileSync(path.join(root, '.fixture-home/snapshot-gate.open'), '');
    const verdict = JSON.parse(ok(root, 'review', 'status', '--phase', 'a', '--wait'));
    assert.equal(verdict.summary, 'README reads feature; git true; staged README.md; link true');
    assert.equal(existsSync(workdir), false, 'the snapshot folder is removed');
    assert.equal(git(root, 'worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')).length, 1, 'no Git worktree is left');
    writeFileSync(path.join(root, 'README.md'), 'feature\n');
    git(root, 'add', '--', 'README.md');
    assert.equal(git(root, 'status', '--porcelain'), status, 'the status of the checkout is as it was');
  });

  test('a detached review whose snapshot cannot be created fails with the reason and never reads the checkout', () => {
    const root = fixture();
    for (const via of ['codex', 'claude', 'opencode', 'agy']) writeFileSync(path.join(root, `.fixture-home/fake-${via}`), SNAPSHOT_READER);
    writeFileSync(path.join(root, '.fixture-home/snapshot-gate.open'), '');
    validatedCandidate(root);
    // The system temporary folder doesn't exist for this job.
    cli(root, { TMPDIR: path.join(root, '.fixture-home/no-such-folder') }, 'review', 'run', '--type', 'functional', '--phase', 'a', '--detach');
    const ended = cli(root, {}, 'review', 'status', '--phase', 'a', '--wait');
    assert.notEqual(ended.status, 0, ended.text);
    assert.match(ended.text, /could not create the review snapshot/);
    assert.equal(existsSync(path.join(root, '.fixture-home/snapshot-workdir')), false, 'no reviewer ran');
    assert.ok(events(root).some((entry) => entry.type === 'review_unavailable' && /review snapshot/.test(entry.reason ?? '')));
  });

  test('earlier review notes: a contract decision explains files outside the owned paths, and phases set aside leave the improvement pass due', () => {
    const outside = validated({ background: false });
    Object.assign(outside.phases.a, { changed: ['src/a.txt', 'docs/usage.md'], validation: { exact: false, valid: false } });
    assert.match(decide(outside).reason, /files outside the owned paths .*docs\/usage\.md/);
    outside.state.phases[0].decisions = [{ type: 'contract', note: 'docs/usage.md documents the new flag of a', source: 'agent' }];
    const explained = decide(outside);
    assert.deepEqual([explained.action, JSON.parse(explained.command.at(-1))], ['validate', ['docs/usage.md', 'src/a.txt']], JSON.stringify(explained));
    const ended = { phases: [phase('a', { status: 'active' }), phase('b', { status: 'parked', blockerKind: 'external' }), phase('c', { depends_on: ['b'] })] };
    assert.match(improvementPassMissing(ended, ended.phases[0]) ?? '', /needs its improvement pass/);
    assert.equal(improvementPassMissing({ phases: [ended.phases[0], phase('b')] }, ended.phases[0]), null, 'an open phase still defers it');
  });

  // ---------- The two scenarios, side by side ----------

  // Started by the first test that needs them, so a run filtered to the table tests spawns nothing.
  let started = null;
  const scenarios = () => (started ??= Promise.all([inChild('twelve'), inChild('two')]));

  test('demo: on the twelve-phase fixture reviews run in the background, a planted failure becomes a correction phase, and nothing waits on them', async () => {
    const [run] = await scenarios();
    const { actions } = run;
    assert.equal(actions.at(-1).action, 'final-report', JSON.stringify(actions.at(-1)));
    assert.equal(actions.filter((action) => action.action === 'stop').length, 0);
    assert.match(run.finished.text, /Final report: /);
    // Completed with its review pending, the phase hands over to the next ready one at once.
    // On a loaded machine its review may have ended already: its verdict is then recorded first, never waited for.
    const completeP01 = actions.findIndex((action) => action.action === 'complete' && action.phase === 'p01');
    const activateP02 = actions.findIndex((action) => action.action === 'activate' && action.phase === 'p02');
    assert.ok(activateP02 > completeP01, 'p02 is activated after p01 is completed');
    assert.ok(actions.slice(completeP01 + 1, activateP02).every((action) => action.action === 'record'), JSON.stringify(actions.slice(completeP01 + 1, activateP02)));
    const detached = actions.filter((action) => action.action === 'review-detached');
    for (const id of ['p01', 'p02', 'p05', 'p08']) assert.ok(detached.some((action) => action.command.includes(id)), `${id} was reviewed in the background`);
    assert.ok(detached.every((action) => action.command.at(-1) === '--detach' && action.command.includes('functional')));
    // The sensitive phase and the last open phase are reviewed blocking.
    assert.ok(actions.some((action) => action.action === 'review' && action.phase === 'p06' && action.command.includes('functional,security')));
    assert.ok(actions.some((action) => action.action === 'review' && action.command.join(' ').includes('p12')));
    // The planted failure: a correction phase with a new ID, appended after the phases kept byte for byte.
    const correction = YAML.parse(run.roadmap).phases.find((item) => item.generated === true);
    assert.equal(correction.id, 'p13');
    assert.deepEqual([correction.depends_on, correction.owns, correction.corrects, correction.verify], [['p08'], ['src/p08.txt'], 'p08', ['test -f src/p08.txt']]);
    assert.match(correction.done_when.join('\n'), /The note of p08 lacks its date/);
    assert.ok(run.roadmap.startsWith(run.original), 'the existing phases keep their bytes');
    assert.ok(actions.some((action) => action.action === 'record' && action.command.slice(0, 4).join(' ') === 'wave complete p08 --review'));
    assert.ok(actions.some((action) => action.action === 'commit' && action.phase === 'p13'));
    assert.ok(actions.some((action) => action.action === 'review' && action.command.join(' ').includes('p13')), 'the correction phase is reviewed blocking');
    assert.ok(actions.some((action) => action.action === 'complete' && action.phase === 'p13'));
    // Every delivered tree has its receipt: passing ones attached to the committed trees, the failed one corrected.
    assert.equal(run.state.phases.length, 13);
    assert.ok(run.state.phases.every((item) => item.status === 'completed' && !item.reviewPending));
    assert.deepEqual([run.receipts.p01.status, run.receipts.p01.background], ['pass', true]);
    assert.deepEqual([run.receipts.p08.status, run.receipts.p08.background], ['fail', true]);
    assert.equal(run.receipts.p13.status, 'pass');
    // Waiting time: the blocking reviews were waited for, the background ones never.
    const figures = run.metrics.projects[0].runs.find((entry) => entry.id === 'R-0001');
    assert.equal(figures.review_waiting_seconds.background, 0);
    assert.ok(figures.review_waiting_seconds.blocking >= 2, JSON.stringify(figures.review_waiting_seconds));
  });

  test('finish --check refuses a pending review and a failed one without a completed correction; a dossier review stays fresh after a correction phase only', async () => {
    const [, run] = await scenarios();
    // b is the last open phase, so its review blocks; a's review was still held when every phase was completed.
    assert.ok(run.actions.some((action) => action.action === 'review-detached' && action.phase === 'a'));
    assert.ok(run.actions.some((action) => action.action === 'review' && action.phase === 'b'));
    assert.deepEqual(run.actions.at(-1), { ...run.actions.at(-1), action: 'wait', command: ['finish', '--wait-reviews'] });
    assert.deepEqual(run.pendingMark?.types, ['functional']);
    assert.ok(run.preCommit.some((entry) => entry.phase === 'a' && entry.reviewPending?.a?.includes('functional')), JSON.stringify(run.preCommit));
    assert.match(run.pendingCheck, /phase a: its functional review runs in the background and is not recorded yet/);
    assert.ok(run.events.some((entry) => entry.type === 'review_wait' && entry.background === true));
    assert.deepEqual(run.record.command.slice(0, 4), ['wave', 'complete', 'a', '--review']);
    assert.match(run.roadmapAfterRecord, /id: a-fix/);
    assert.equal(run.dossierAfterCorrection, 0, 'a generated correction phase keeps the dossier review');
    assert.match(run.dossierAfterOtherEdit, /discovery snapshot is stale/);
    assert.match(run.failedCheck, /phase a: its functional review failed in the background and its correction phase a-fix is not completed/);
    assert.match(run.terminal, /correction phase a-fix is not completed/);
    assert.equal(run.last.action, 'final-report', JSON.stringify(run.last));
    assert.equal(run.allActions.filter((action) => action.action === 'stop').length, 0);
    assert.match(run.finished.text, /Final report: /);
    assert.ok(run.events.some((entry) => entry.type === 'correction_phase_added' && entry.phase === 'a-fix' && entry.corrects === 'a'));
  });
}
