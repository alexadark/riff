import assert from 'node:assert/strict';
import test from 'node:test';
import { decide, ROWS } from '../riff/lib/pilot/index.mjs';

// Facts as riff/lib/pilot/facts.mjs reads them, built by hand: the decision is a pure function of them.
const BASE = 'b'.repeat(40);
const STAGED = 'c'.repeat(40);
const OPEN_RUN = { current: { id: 'R-0001', driver: null, heartbeat_at: null }, last_id: 1 };

const phase = (id, extra = {}) => ({ id, title: id, priority: 'P1', status: 'ready', depends_on: [], owns: [`src/${id}.txt`], done_when: [`${id} works`], verify: [`test -f src/${id}.txt`], sensitive: false, ...extra });
const review = (extra = {}) => ({ valid: false, failedOnStaged: false, failedRounds: 0, lastFindings: [], ...extra });

function phaseFacts(extra = {}) {
  return {
    baseTree: BASE, changed: ['src/a.txt'], verify: { commands: 1, neverRed: [] },
    validation: { exact: false, valid: false }, reviews: { functional: review(), security: review() },
    stagedProof: 'validation', headProof: 'validation', retryAt: null, improvementNeeded: false, ...extra,
  };
}

// An active phase `a` with a staged candidate; `stage` says how far it got.
function activeFacts({ stage = 'staged', phaseExtra = {}, factsExtra = {}, ...over } = {}) {
  const proof = { validation: { exact: true, valid: true }, reviews: { functional: review({ valid: true }), security: review({ valid: true }) }, stagedProof: null };
  const stages = {
    staged: {},
    validated: { validation: proof.validation },
    reviewed: proof,
    committed: { ...proof, headProof: null },
  };
  const headTree = stage === 'committed' ? STAGED : BASE;
  return facts({
    phases: [phase('a', { status: 'active', baseCommit: 'base-commit', expectRed: { red: ['test -f src/a.txt'] }, ...phaseExtra }), phase('b', { depends_on: ['a'] })],
    git: { head: stage === 'committed' ? 'head-commit' : 'base-commit', headTree, staged: STAGED, unstaged: [] },
    active: { a: phaseFacts({ ...stages[stage], ...factsExtra }) },
    ...over,
  });
}

function facts({ phases = [phase('a')], runs = OPEN_RUN, active = {}, state = {}, ...over } = {}) {
  return {
    errors: [], stateDir: '.riff-data',
    state: { version: 1, phases, activeWave: Object.keys(active).length ? { phase: Object.keys(active)[0] } : null, runs, lastValidation: null, deferred: [], ...state },
    roadmap: { changed: false, refused: null }, contract: null, discovery: { enrolled: false, error: null },
    access: { state: 'unknown', missing: [] }, jobs: [],
    git: { head: 'base-commit', headTree: BASE, staged: BASE, unstaged: [] }, maxFailedRounds: 2,
    phases: active, pendingIntegration: [], end: null, ...over,
  };
}

const finished = (end = {}) => facts({ phases: [phase('a', { status: 'completed', commit: 'head-commit' })], end: { terminalError: null, trackedClean: true, delivery: { valid: false, failedOnHead: false }, ...end } });
const failedValidation = (extra = {}) => ({ status: 'fail', candidate: STAGED, at: '2026-12-05T10:00:00.000Z', summary: 'verify test -f src/a.txt fail: exited 1', ...extra });

// One case per row this version builds: the facts that make the row hold, and the action it must return.
const CASES = [
  ['T-01', 'an unreadable state stops', facts({ errors: ['RIFF state can\'t be read: missing state.json'] }), { action: 'stop', reason: /state can't be read/ }],
  ['T-05', 'a changed roadmap is synchronized', facts({ roadmap: { changed: true, refused: null } }), { action: 'sync', command: ['wave', 'sync'] }],
  ['T-05', 'a roadmap change sync refuses stops', facts({ roadmap: { changed: true, refused: 'cannot change normalized plan fields for completed phase a: title' } }), { action: 'stop', reason: /plan fields/ }],
  ['T-06', 'a failing dossier check stops', facts({ discovery: { enrolled: true, error: 'discovery snapshot is stale' } }), { action: 'stop', reason: /discovery snapshot is stale/ }],
  ['T-07', 'untested accesses before a run are tested', facts({ runs: null, contract: { onReviewLimit: 'best-attempt', accessesForUnfinished: 1 } }), { action: 'preflight', command: ['preflight'] }],
  ['T-07', 'accesses preflight found missing stop', facts({ runs: null, contract: { onReviewLimit: 'best-attempt', accessesForUnfinished: 1 }, access: { state: 'missing', missing: ['A-001'] } }), { action: 'stop', reason: /A-001/ }],
  ['T-08', 'an active phase without a starting point is resumed', facts({ phases: [phase('a', { status: 'active' })], active: { a: phaseFacts() } }), { action: 'resume', phase: 'a', command: ['wave', 'resume', 'a'] }],
  ['T-09', 'the next ready phase is activated', facts(), { action: 'activate', phase: 'a', command: ['wave', 'activate', 'a'] }],
  ['T-09', 'the second member of a batch is activated before any work', facts({ phases: [phase('a', { status: 'active', baseCommit: 'base-commit' }), phase('b')], active: { a: phaseFacts({ changed: [] }) } }), { action: 'activate', phase: 'b', command: ['wave', 'activate', 'b'] }],
  ['T-10', 'verify commands run before the work', activeFacts({ phaseExtra: { expectRed: undefined } }), { action: 'expect-red', phase: 'a', command: ['wave', 'validate', 'a', '--expect-red'] }],
  ['T-11', 'a phase without a candidate is built', activeFacts({ git: { head: 'base-commit', headTree: BASE, staged: BASE, unstaged: [] }, factsExtra: { changed: [] } }), { action: 'build', phase: 'a', role: 'whole-phase', command: null }],
  ['T-11', 'a candidate with files outside the owned paths goes back to the builder', activeFacts({ factsExtra: { changed: ['src/a.txt', 'README.md'] } }), { action: 'build', phase: 'a', reason: /README\.md/ }],
  ['T-11', 'a failed validation records the targeted correction first', activeFacts({ phaseExtra: { validation: failedValidation() }, state: { lastValidation: failedValidation({ phase: 'a' }) } }), { action: 'fix', phase: 'a', role: 'bounded-change', command: ['wave', 'retry', 'a', '--reason', 'targeted correction of the failed validation'] }],
  ['T-11', 'a recorded targeted correction is made by the agent', activeFacts({ phaseExtra: { attempts: 1, validation: failedValidation() }, factsExtra: { retryAt: '2026-12-05T10:05:00.000Z' } }), { action: 'fix', phase: 'a', command: null }],
  ['T-11', 'a failed review with rounds left is fixed', activeFacts({ stage: 'validated', factsExtra: { reviews: { functional: review({ failedOnStaged: true, failedRounds: 1 }), security: review() } } }), { action: 'fix', phase: 'a', command: null, reason: /functional review failed/ }],
  ['T-12', 'a staged candidate is validated', activeFacts(), { action: 'validate', phase: 'a', command: ['wave', 'validate', 'a', '--run', '--paths', '["src/a.txt"]'] }],
  ['T-13', 'a validated candidate is reviewed', activeFacts({ stage: 'validated' }), { action: 'review', phase: 'a', command: ['review', 'run', '--type', 'functional', '--phase', 'a'] }],
  ['T-13', 'a sensitive phase gets a functional and a security review', activeFacts({ stage: 'validated', phaseExtra: { sensitive: true } }), { action: 'review', phase: 'a', command: ['review', 'run', '--type', 'functional,security', '--phase', 'a'] }],
  ['T-14', 'a review at its round limit keeps the best attempt when the run contract says so', activeFacts({ stage: 'validated', contract: { onReviewLimit: 'best-attempt', accessesForUnfinished: 0 }, factsExtra: { reviews: { functional: review({ failedOnStaged: true, failedRounds: 2, lastFindings: ['HIGH'] }), security: review() }, bestAttempt: { types: ['functional'], candidate: STAGED, rounds: [{ type: 'functional', round: 2 }], findings: [{ type: 'functional', severity: 'HIGH' }], problem: null } } }), { action: 'accept-best-attempt', phase: 'a', command: ['wave', 'complete', 'a', '--best-attempt'] }],
  ['T-15', 'a review at its round limit sets the phase aside', activeFacts({ stage: 'validated', factsExtra: { reviews: { functional: review({ failedOnStaged: true, failedRounds: 2 }), security: review() } } }), { action: 'set-aside', phase: 'a', command: ['wave', 'park', 'a', '--kind', 'validation-failure', '--reason', 'functional review reached its round limit (2 of 2)'] }],
  ['T-15', 'a validation that fails after the targeted correction sets the phase aside', activeFacts({ phaseExtra: { attempts: 1, validation: failedValidation() }, factsExtra: { retryAt: '2026-12-05T09:00:00.000Z' } }), { action: 'set-aside', phase: 'a', command: ['wave', 'park', 'a', '--kind', 'validation-failure', '--reason', 'validation failed again after the targeted correction'] }],
  ['T-16', 'a proven candidate is committed', activeFacts({ stage: 'reviewed' }), { action: 'commit', phase: 'a', command: null }],
  ['T-17', 'the last open phase records its improvement pass', activeFacts({ stage: 'committed', factsExtra: { improvementNeeded: true } }), { action: 'improve', phase: 'a', command: ['improve', 'record', '--phase', 'a', '--file', '.riff-data/improvements-a.json'] }],
  ['T-18', 'a committed phase is completed', activeFacts({ stage: 'committed' }), { action: 'complete', phase: 'a', command: ['wave', 'complete', 'a', '--commit', 'HEAD'] }],
  ['T-19', 'a phase merged from a batch worktree is imported', facts({ phases: [phase('a')], pendingIntegration: [{ phase: 'a', worktree: '/work/a', branch: 'phase-a', merged: true }] }), { action: 'integrate', phase: 'a', command: ['state', 'import', '--from', '/work/a', '--phase', 'a'] }],
  ['T-19', 'a phase completed in a batch worktree is merged first', facts({ phases: [phase('a')], pendingIntegration: [{ phase: 'a', worktree: '/work/a', branch: 'phase-a', merged: false }] }), { action: 'integrate', phase: 'a', command: null, reason: /merge branch phase-a/ }],
  ['T-20', 'a finished run gets its delivery review', finished(), { action: 'delivery-review', command: ['review', 'run', '--type', 'delivery'] }],
  ['T-21', 'a reviewed delivery names the finish command', finished({ delivery: { valid: true, failedOnHead: false } }), { action: 'final-report', command: ['finish', '--check'] }],
  ['T-22', 'no run and nothing ready stops', facts({ runs: { current: null, last_id: 1 }, phases: [phase('a', { status: 'completed' })] }), { action: 'stop', reason: /complete/ }],
];

// Rows another version builds: their condition can hold, and they stop with the reason naming what is missing.
const LATER = [
  ['T-02', activeFacts({ state: { runs: { current: { id: 'R-0001', driver: { session: 'other' } }, last_id: 1 } } }), /driver/],
  ['T-03', facts({ jobs: [{ kind: 'review', phase: 'a', status: 'running' }] }), /detached/],
  ['T-04', facts({ jobs: [{ kind: 'review', phase: 'a', status: 'finished', recorded: false }] }), /detached/],
];

test('the table lists every row of the contract once, in order', () => {
  assert.deepEqual(ROWS.map((row) => row.id), Array.from({ length: 23 }, (_, index) => `T-${String(index + 1).padStart(2, '0')}`));
});

for (const [row, label, input, expected] of CASES) {
  test(`${row}: ${label} (${expected.action})`, () => {
    const result = decide(input);
    assert.equal(result.row, row, JSON.stringify(result));
    for (const [key, value] of Object.entries(expected)) {
      if (value instanceof RegExp) assert.match(result[key], value);
      else assert.deepEqual(result[key], value, key);
    }
    assert.deepEqual(decide(input), result, 'the same facts give the same action');
  });
}

for (const [row, input, reason] of LATER) {
  test(`${row} stops with its reason until the version that builds it`, () => {
    const result = decide(input);
    assert.deepEqual([result.row, result.action], [row, 'stop']);
    assert.match(result.reason, reason);
    assert.match(result.reason, /in this version/);
  });
}

test('T-23: a state the table does not cover stops with the facts read', () => {
  // A stop with a recorded kind sets the phase aside (test/set-aside.test.mjs); one without a kind is the owner's.
  const input = facts({ phases: [phase('a', { status: 'parked', blockerKind: null }), phase('b', { depends_on: ['a'] })] });
  const result = decide(input);
  assert.deepEqual([result.row, result.action, result.command], ['T-23', 'stop', null]);
  assert.match(result.reason, /a parked/);
  assert.deepEqual(result.facts.phases, { a: 'parked', b: 'ready' });
});
