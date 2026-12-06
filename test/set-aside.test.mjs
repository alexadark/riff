import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { decide, nextAction } from '../riff/lib/pilot/index.mjs';
import { dependentsOf, setAsidePhases } from '../riff/lib/phase-selection.mjs';
import { attemptCandidates } from '../riff/lib/review/rounds.mjs';
import { execute, riff, setupProject } from './fixtures/twelve-phases/driver.mjs';
import { baseEnv, cleanup, cli, FAKE, git } from './helpers/reviewers.mjs';

test.after(cleanup);

// ---------- The transition table, from facts built by hand ----------

const BASE = 'b'.repeat(40);
const STAGED = 'c'.repeat(40);
const EARLIER = 'e'.repeat(40);
const OPEN_RUN = { current: { id: 'R-0001', driver: null, heartbeat_at: null }, last_id: 1 };
const BEST = { contract: { onReviewLimit: 'best-attempt', accessesForUnfinished: 0 } };

const phase = (id, extra = {}) => ({ id, title: id, priority: 'P1', status: 'ready', depends_on: [], owns: [`src/${id}.txt`], done_when: [`${id} works`], verify: [`test -f src/${id}.txt`], sensitive: false, ...extra });
const review = (extra = {}) => ({ valid: false, failedOnStaged: false, failedRounds: 0, lastFindings: [], ...extra });
const plan = (findings = [{ type: 'functional', severity: 'HIGH' }], problem = null) => ({ types: ['functional'], candidate: EARLIER, rounds: [{ type: 'functional', round: 1 }], findings, problem });

function facts({ phases, active = {}, ...over }) {
  return {
    errors: [], stateDir: '.riff-data',
    state: { version: 1, phases, activeWave: Object.keys(active).length ? { phase: Object.keys(active)[0] } : null, runs: OPEN_RUN, lastValidation: null, deferred: [] },
    roadmap: { changed: false, refused: null }, contract: null, discovery: { enrolled: false, error: null },
    access: { state: 'unknown', missing: [] }, jobs: [],
    git: { head: 'base-commit', headTree: BASE, staged: STAGED, unstaged: [] }, maxFailedRounds: 2,
    phases: active, pendingIntegration: [], end: null, ...over,
  };
}

// Phase `a` at its functional review round limit, with `b` depending on it and `c` independent.
function atLimit({ bestAttempt, ...over } = {}) {
  return facts({
    phases: [phase('a', { status: 'active', baseCommit: 'base-commit', expectRed: { red: ['test -f src/a.txt'] } }), phase('b', { depends_on: ['a'] }), phase('c', { depends_on: ['b'] }), phase('d')],
    active: { a: {
      baseTree: BASE, changed: ['src/a.txt'], verify: { commands: 1, neverRed: [] }, validation: { exact: true, valid: true },
      reviews: { functional: review({ failedOnStaged: true, failedRounds: 2, lastFindings: ['HIGH'] }), security: review() },
      stagedProof: 'functional', headProof: 'validation', retryAt: null, improvementNeeded: false, ...(bestAttempt === undefined ? {} : { bestAttempt }),
    } },
    ...over,
  });
}

const ended = (end = {}) => ({ end: { terminalError: null, trackedClean: true, delivery: { valid: false, failedOnHead: false }, ...end } });
const stoppedRun = (extra = {}) => facts({
  phases: [phase('a', { status: 'completed', commit: 'head-commit' }), phase('b', { status: 'blocked', blockerKind: 'third-party-verification', reason: 'Waiting for the provider' }), phase('c', { depends_on: ['b'] }), phase('d', { depends_on: ['c'] })],
  git: { head: 'head-commit', headTree: BASE, staged: BASE, unstaged: [] }, ...extra,
});

const withPhase = (input, extra) => ({ ...input, state: { ...input.state, phases: [...input.state.phases, extra] } });

const CASES = [
  ['the best attempt is accepted at the round limit', atLimit({ ...BEST, bestAttempt: plan() }), { row: 'T-14', action: 'accept-best-attempt', phase: 'a', command: ['wave', 'complete', 'a', '--best-attempt'] }],
  ['a remaining CRITICAL finding sets the phase aside', atLimit({ ...BEST, bestAttempt: plan([{ type: 'functional', severity: 'CRITICAL' }], { kind: 'refused', reason: 'the best attempt keeps functional CRITICAL "Data loss", which is never accepted as best attempt' }) }),
    { row: 'T-15', action: 'set-aside', command: ['wave', 'park', 'a', '--kind', 'validation-failure', '--reason', 'functional review reached its round limit (2 of 2); best attempt refused: the best attempt keeps functional CRITICAL "Data loss", which is never accepted as best attempt'], reason: /with the phases that depend on it \(b, c\)/ }],
  ['a remaining security HIGH finding sets the phase aside', atLimit({ ...BEST, bestAttempt: plan([{ type: 'security', severity: 'HIGH' }], { kind: 'refused', reason: 'the best attempt keeps security HIGH "Open endpoint", which is never accepted as best attempt' }) }), { row: 'T-15', action: 'set-aside', reason: /security HIGH/ }],
  ['on_review_limit park sets the phase aside as before', atLimit({ contract: { onReviewLimit: 'park', accessesForUnfinished: 0 } }), { row: 'T-15', action: 'set-aside', command: ['wave', 'park', 'a', '--kind', 'validation-failure', '--reason', 'functional review reached its round limit (2 of 2)'] }],
  ['a project without a run contract parks as before', atLimit(), { row: 'T-15', action: 'set-aside', command: ['wave', 'park', 'a', '--kind', 'validation-failure', '--reason', 'functional review reached its round limit (2 of 2)'] }],
  ['unstaged changes in the files to restore stop without a guess', atLimit({ ...BEST, bestAttempt: plan(undefined, { kind: 'unstaged', reason: 'restoring the best attempt would overwrite unstaged changes in src/a.txt: stage them or restore them first' }) }), { row: 'T-14', action: 'stop', reason: /unstaged changes in src\/a\.txt/ }],
  ['a stopped phase and its dependents are set aside, and the other ready phase goes on', withPhase(stoppedRun(), phase('e')), { row: 'T-09', action: 'activate', phase: 'e', command: ['wave', 'activate', 'e'] }],
  ['with nothing else ready the run reaches its delivery review', stoppedRun(ended()), { row: 'T-20', action: 'delivery-review', command: ['review', 'run', '--type', 'delivery'], reason: /set aside \(b blocked \(third-party-verification\) with c, d\)/ }],
  ['then its final report', stoppedRun(ended({ delivery: { valid: true, failedOnHead: false } })), { row: 'T-21', action: 'final-report', command: ['finish', '--check'], reason: /writes the final report/ }],
  ['a stop without a recorded kind is not set aside: nothing is guessed', facts({ phases: [phase('a', { status: 'completed', commit: 'head-commit' }), phase('b', { status: 'parked', blockerKind: null })], git: { head: 'head-commit', headTree: BASE, staged: BASE, unstaged: [] }, ...ended() }), { row: 'T-23', action: 'stop' }],
];

test('the table accepts the best attempt, sets a stuck phase aside with its dependents, and still reaches the end of the run', () => {
  for (const [label, input, expected] of CASES) {
    const result = decide(input);
    for (const [key, value] of Object.entries(expected)) {
      if (value instanceof RegExp) assert.match(result[key], value, label);
      else assert.deepEqual(result[key], value, `${label}: ${key}`);
    }
  }
  const phases = stoppedRun().state.phases;
  assert.deepEqual([...setAsidePhases(phases)], [['b', 'b'], ['c', 'b'], ['d', 'b']]);
  assert.deepEqual(dependentsOf(phases, 'b'), ['c', 'd']);
});

test('the best attempt is the candidate with the fewest blocking findings, the latest on a tie', () => {
  const entry = (round, candidate, severities, at) => ({ round, candidate, at, summary: 'x', findings: severities.map((severity, index) => ({ severity, title: `finding ${round}.${index}` })) });
  const rounds = (log) => ({ id: 'a', reviewRounds: { functional: { failed: log.length, total: log.length, log } } });
  const fewest = attemptCandidates(rounds([entry(1, 'one', ['HIGH'], '2026-12-05T10:00'), entry(2, 'two', ['HIGH', 'HIGH', 'MEDIUM'], '2026-12-05T11:00')]), ['functional']);
  assert.deepEqual(fewest.map((item) => [item.candidate, item.blocking]), [['one', 1], ['two', 2]]);
  const tie = attemptCandidates(rounds([entry(1, 'one', ['HIGH', 'LOW'], '2026-12-05T10:00'), entry(2, 'two', ['CRITICAL'], '2026-12-05T11:00')]), ['functional']);
  assert.deepEqual(tie.map((item) => item.candidate), ['two', 'one']);
  assert.deepEqual(tie[0].findings, [{ type: 'functional', severity: 'CRITICAL', title: 'finding 2.0' }]);
  // Two types at their limit: a candidate only one of them reviewed is never chosen.
  const both = { id: 'a', reviewRounds: {
    functional: { failed: 2, total: 2, log: [entry(1, 'one', ['HIGH', 'HIGH'], '2026-12-05T10:00'), entry(2, 'two', ['HIGH', 'HIGH'], '2026-12-05T11:00')] },
    security: { failed: 2, total: 2, log: [entry(1, 'two', ['MEDIUM'], '2026-12-05T12:00'), entry(2, 'three', ['MEDIUM'], '2026-12-05T13:00')] },
  } };
  assert.deepEqual(attemptCandidates(both, ['functional', 'security']).map((item) => item.candidate), ['two']);
  both.reviewRounds.security.log.shift();
  assert.deepEqual(attemptCandidates(both, ['functional', 'security']), []);
});

// ---------- The twelve-phase fixture with a reviewer that fails given phases ----------

const finding = (severity, title) => ({ severity, title, location: 'src/file.txt:1', evidence: 'Seen in the diff.', recommendation: 'Fix it.' });

// The stand-in reviewers of the helpers, with one addition: a `<type>:<phase>` entry of fake-failing.json gives the
// findings of each successive review of that phase and type; its last entry repeats.
const FAILING = FAKE.replace("const body = behavior === 'invalid'", `const failing = (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'fake-failing.json'), 'utf8')); } catch { return {}; } })();
const reviewed = (prompt.match(/^Phase (\\S+):/m) || [])[1];
const reviewType = (prompt.match(/Review type: (\\w+)/) || [])[1];
const failRounds = reviewed ? failing[reviewType + ':' + reviewed] : null;
if (failRounds) {
  const counter = path.join(dir, 'fake-round-' + reviewType + '-' + reviewed);
  const seen = fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0;
  fs.writeFileSync(counter, String(seen + 1));
  verdicts.pass = { status: 'fail', summary: 'Fake reviewer found blocking findings.', evidence: ['Read the staged diff.'], findings: failRounds[Math.min(seen, failRounds.length - 1)] };
}
const body = behavior === 'invalid'`);

function project({ failing, contract }) {
  const root = setupProject();
  for (const via of ['codex', 'claude', 'opencode']) writeFileSync(path.join(root, `.fixture-home/fake-${via}`), FAILING);
  writeFileSync(path.join(root, '.fixture-home/fake-failing.json'), JSON.stringify(failing));
  if (contract) {
    const file = path.join(root, 'docs', 'specs', 'run-contract.json');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ version: 1, ...contract }, null, 2)}\n`);
    git(root, 'add', '--', 'docs/specs/run-contract.json');
    git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Run contract');
  }
  return root;
}

const state = (root) => JSON.parse(readFileSync(path.join(root, '.riff-data', 'state.json'), 'utf8'));
const events = (root) => readFileSync(path.join(root, '.riff-data', 'events.ndjson'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
const stage = (root, file, text) => { writeFileSync(path.join(root, file), text); git(root, 'add', '--', file); };

// What the agent does besides the fixture driver's own steps: a fix rewrites the phase's file and stages it, and a
// phase listed in `blocked` waits for a third party instead of being built.
function agentStep(root, action, blocked) {
  if (action.action === 'fix' && action.command === null) {
    stage(root, `src/${action.phase}.txt`, `${action.phase} corrected ${Date.now()}\n`);
    return true;
  }
  if (action.action === 'build' && blocked[action.phase]) {
    riff(root, 'wave', 'block', action.phase, '--kind', 'third-party-verification', '--reason', blocked[action.phase]);
    return true;
  }
  return false;
}

// Asks the pilot and executes each action until `until(action)` holds (that action is returned unexecuted), or until
// `final-report` or `stop`. The same action twice in a row is a loop and fails.
function driveUntil(root, until, { blocked = {}, actions = [] } = {}) {
  const saved = { ...process.env };
  Object.assign(process.env, baseEnv(root));
  try {
    while (actions.length < 400) {
      const action = nextAction(root);
      assert.notDeepEqual(action, actions.at(-1), `the pilot repeated ${JSON.stringify(action)}`);
      actions.push(action);
      if (until(action) || ['final-report', 'stop'].includes(action.action)) return action;
      if (!agentStep(root, action, blocked)) execute(root, action);
    }
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
  throw new Error('no end after 400 actions');
}

test('a CRITICAL finding left in the best attempt sets the phase aside, the command refuses it, and the run still reaches its final report', () => {
  const root = project({ failing: { 'functional:p01': [[finding('CRITICAL', 'Deletes the user file')], [finding('CRITICAL', 'Deletes the user file'), finding('HIGH', 'No backup')]] }, contract: {} });
  const action = driveUntil(root, (item) => ['accept-best-attempt', 'set-aside'].includes(item.action));
  assert.equal(action.action, 'set-aside', JSON.stringify(action));
  assert.match(action.reason, /CRITICAL "Deletes the user file", which is never accepted as best attempt/);
  assert.match(action.reason, /with the phases that depend on it \(p02, p03, p04, p05, p06, p07, p08, p09, p10, p11, p12\)/);
  const refused = cli(root, {}, 'wave', 'complete', 'p01', '--best-attempt');
  assert.notEqual(refused.status, 0);
  assert.match(refused.text, /best attempt refused for p01: .*never accepted as best attempt/);
  // An edit made after the review and not staged belongs to the phase's work too.
  writeFileSync(path.join(root, 'src', 'p01.txt'), 'p01 edited after the review\n');
  execute(root, action);
  assert.equal(state(root).phases[0].status, 'parked');
  assert.deepEqual(events(root).find((entry) => entry.type === 'phases_set_aside').dependents, ['p02', 'p03', 'p04', 'p05', 'p06', 'p07', 'p08', 'p09', 'p10', 'p11', 'p12']);
  // Set aside alone, its rejected work left the checkout and is kept: the run reaches its final report.
  assert.equal(git(root, 'status', '--porcelain', '--untracked-files=no'), '');
  assert.equal(git(root, 'show', 'refs/riff/set-aside/p01:src/p01.txt'), 'p01 edited after the review');
  const last = driveUntil(root, () => false);
  assert.equal(last.action, 'final-report', JSON.stringify(last));
  const report = readFileSync(path.join(root, riff(root, ...last.command).match(/^Final report: (.+)$/m)[1]), 'utf8');
  assert.match(report, /^- p01 Add p01: set aside, parked \(validation-failure\)\. .*Its work is kept at refs\/riff\/set-aside\/p01/m);
});

test('with on_review_limit park the phase is set aside with its work kept, and the owner-only --accept-risks completion still works', () => {
  const root = project({ failing: { 'functional:p01': [[finding('HIGH', 'Missing input check')]] }, contract: { on_review_limit: 'park' } });
  const action = driveUntil(root, (item) => ['accept-best-attempt', 'set-aside'].includes(item.action));
  assert.deepEqual([action.action, action.command], ['set-aside', ['wave', 'park', 'p01', '--kind', 'validation-failure', '--reason', 'functional review reached its round limit (2 of 2)']]);
  assert.match(cli(root, {}, 'wave', 'complete', 'p01', '--best-attempt').text, /sets on_review_limit to park/);
  execute(root, action);
  // Set aside for the run, the candidate left the checkout, and the pilot goes on to the end of the run.
  assert.equal(git(root, 'status', '--porcelain', '--untracked-files=no'), '');
  Object.assign(process.env, baseEnv(root));
  assert.equal(nextAction(root).action, 'delivery-review');
  // The owner's path: the kept candidate restored, residual risk, its commit, completion with accepted risks.
  git(root, 'restore', '--source=refs/riff/set-aside/p01', '--staged', '--worktree', '--', 'src/p01.txt');
  riff(root, 'wave', 'risk', 'p01', '--kind', 'edge-case', '--severity', 'HIGH', '--summary', 'Missing input check', '--note', 'The owner accepts it for the fixture');
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Deliver p01 as accepted');
  riff(root, 'wave', 'complete', 'p01', '--commit', 'HEAD', '--accept-risks', '--reason', 'The owner accepts the open finding for this fixture');
  const p01 = state(root).phases[0];
  assert.deepEqual([p01.status, p01.acceptance.source, p01.acceptance.waived.map((entry) => entry.type)], ['completed', 'owner', ['functional']]);
  Object.assign(process.env, baseEnv(root));
  assert.deepEqual(nextAction(root).command, ['wave', 'activate', 'p02']);
});

test('a batch member stopped at its review limit leaves the shared candidate, and the other is validated, reviewed and committed without its work', () => {
  const root = project({ failing: { 'functional:p03': [[finding('HIGH', 'Wrong note')]] }, contract: { on_review_limit: 'park' } });
  const actions = [];
  const aside = driveUntil(root, (item) => item.action === 'set-aside', { actions });
  assert.equal(aside.phase, 'p03', JSON.stringify(aside));
  assert.equal(git(root, 'ls-files', '--', 'src/p03.txt', 'src/p04.txt'), 'src/p03.txt\nsrc/p04.txt');
  const output = riff(root, ...aside.command);
  assert.match(output, /The staged work of p03 is kept at refs\/riff\/set-aside\/p03 .*Its files left the shared candidate: src\/p03\.txt\./);
  assert.match(output, /git restore --source=refs\/riff\/set-aside\/p03 --staged --worktree -- src\/p03\.txt/);
  assert.match(git(root, 'show', 'refs/riff/set-aside/p03:src/p03.txt'), /p03 corrected/);
  assert.equal(git(root, 'ls-files', '--', 'src/p03.txt'), '');
  // Put back by hand, the stopped work is named by the pilot and refused by the commit gate.
  git(root, 'checkout', 'refs/riff/set-aside/p03', '--', 'src/p03.txt');
  Object.assign(process.env, baseEnv(root));
  const named = nextAction(root);
  assert.deepEqual([named.action, named.phase], ['build', 'p04'], JSON.stringify(named));
  assert.match(named.reason, /still holds the work of p03, which is stopped \(src\/p03\.txt\)/);
  const refused = spawnSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Deliver p04'], { cwd: root, encoding: 'utf8' });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /RIFF pre-commit blocked: the staged candidate still holds the work of p03/);
  git(root, 'restore', '--source=HEAD', '--staged', '--worktree', '--', 'src/p03.txt');
  // The remaining tree is validated and reviewed again before its commit.
  const from = actions.length;
  const commit = driveUntil(root, (item) => item.action === 'commit', { actions });
  assert.deepEqual([commit.action, commit.phase], ['commit', 'p04'], JSON.stringify(commit));
  const between = actions.slice(from).map((item) => item.action);
  assert.ok(between.includes('validate') && between.includes('review'), between.join(', '));
  execute(root, commit);
  assert.equal(git(root, 'ls-tree', '--name-only', 'HEAD', 'src/'), 'src/p01.txt\nsrc/p02.txt\nsrc/p04.txt');
});

test('demo: one phase waits for a third party, one fails its review twice, and the run still ends with one final report', () => {
  const root = project({
    failing: { 'functional:p09': [[finding('HIGH', 'Note lacks a date')], [finding('HIGH', 'Note lacks a date'), finding('HIGH', 'Note lacks an author')]] },
    contract: { on_review_limit: 'best-attempt', human_gestures: [{ id: 'G-001', when: 'end-of-run', what: 'Read the last note', phases: ['p12'] }] },
  });
  const blocked = { p11: 'Waiting for the provider to confirm the note format' };
  const actions = [];
  const accept = driveUntil(root, (item) => item.action === 'accept-best-attempt', { blocked, actions });
  assert.deepEqual([accept.action, accept.command], ['accept-best-attempt', ['wave', 'complete', 'p09', '--best-attempt']], JSON.stringify(accept));
  const firstRound = state(root).phases.find((item) => item.id === 'p09').reviewRounds.functional.log[0].candidate;
  // Uncommitted work outside the phase's paths survives the restore.
  writeFileSync(path.join(root, 'taste.md'), `${readFileSync(path.join(root, 'taste.md'), 'utf8')}local edit\n`);
  writeFileSync(path.join(root, 'scratch.txt'), 'untracked\n');
  execute(root, accept);
  assert.equal(readFileSync(path.join(root, 'src', 'p09.txt'), 'utf8'), 'p09\n', 'the first round had the fewest blocking findings');
  assert.equal(git(root, 'write-tree'), firstRound);
  assert.match(readFileSync(path.join(root, 'taste.md'), 'utf8'), /local edit/);
  assert.ok(existsSync(path.join(root, 'scratch.txt')));
  git(root, 'checkout', '--', 'taste.md');
  git(root, 'clean', '-fq', '--', 'scratch.txt');
  const p09 = state(root).phases.find((item) => item.id === 'p09');
  assert.deepEqual([p09.status, p09.acceptance.source, p09.acceptance.tree, p09.acceptance.risks.map((risk) => risk.summary)], ['active', 'best-attempt', firstRound, ['Note lacks a date']]);
  // The pilot then commits through the pre-commit gate and completes, without a park.
  const last = driveUntil(root, () => false, { blocked, actions });
  assert.equal(last.action, 'final-report', JSON.stringify(last));
  const after = actions.slice(actions.indexOf(accept) + 1);
  assert.deepEqual(after.slice(0, 2).map((item) => [item.action, item.phase]), [['commit', 'p09'], ['complete', 'p09']]);
  assert.ok(events(root).some((entry) => entry.type === 'git_pre_commit' && entry.phase === 'p09' && entry.acceptedBestAttempt?.includes('p09')));
  assert.equal(actions.filter((item) => item.action === 'set-aside' || item.action === 'stop').length, 0);
  assert.deepEqual(state(root).phases.map((item) => item.status), [...Array(10).fill('completed'), 'blocked', 'ready']);
  // The final report: one line per phase, the deferred queue, the gestures and the figures of the run.
  const finished = riff(root, ...last.command);
  const file = finished.match(/^Final report: (.+)$/m)[1];
  const report = readFileSync(path.join(root, file), 'utf8');
  assert.match(report, /^- p09 Add p09: accepted as best attempt at [0-9a-f]{12}, 1 open finding\(s\) kept as residual risks\. Question: p09 was accepted as best attempt with 1 open blocking finding\(s\) after 2 failed functional rounds: keep it as is, or add a correction phase for "Note lacks a date"\?$/m);
  assert.match(report, /^- p11 Add p11: set aside, blocked \(third-party-verification\)\. Needed: an answer or a check from a third party: Waiting for the provider to confirm the note format$/m);
  assert.match(report, /^- p12 Add p12: set aside, depends on p11 \(blocked, third-party-verification\)\. Needed: p11 first$/m);
  assert.match(report, /^- p01 Add p01: completed at [0-9a-f]{12}$/m);
  assert.match(report, /## Deferred queue\n- none/);
  assert.match(report, /## Human gestures\n- G-001 \(end-of-run, p12\): Read the last note/);
  assert.match(report, /^- Phases completed: 10, without a failed validation or review: 9$/m);
  assert.match(report, /^- Stops that needed a human: 1 \(production or third party 1\)$/m);
  assert.equal(report.split('\n').filter((line) => line.startsWith('- p')).length, 12);
  const metrics = JSON.parse(riff(root, 'metrics', '--json'));
  assert.equal(metrics.projects[0].runs.find((run) => run.id === 'R-0001').final_report, true);
  Object.assign(process.env, baseEnv(root));
  const stop = nextAction(root);
  assert.equal(stop.action, 'stop');
  assert.match(stop.reason, /No run is open and no phase is ready: p11 blocked \(third-party-verification\), p12 ready/);
});
