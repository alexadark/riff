import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import YAML from 'yaml';
import { pathsFor } from '../riff/lib/core/paths.mjs';
import { proofVerdict } from '../riff/lib/gates.mjs';
import { decide, readFacts } from '../riff/lib/pilot/index.mjs';
import { noteWrittenArtifact } from '../riff/lib/review/artifact.mjs';
import { noteReview, openRunQuietly } from '../riff/lib/run.mjs';
import { cleanup, gitCommit, lifecycleFixture, REPOSITORY, testRiffHome, writeJson } from './helpers/cli.mjs';
import { FAKE } from './helpers/reviewers.mjs';

// The four seams the delivery review found in a run (P-028), each driven with `riff next` in a temporary project,
// and the two smaller fixes: whole-path matching of contract decisions and the tree a correction phase names.

test.after(cleanup);

// ---------- Helpers ----------

const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const statePath = (root) => path.join(root, '.riff-data', 'state.json');
const stateOf = (root) => JSON.parse(readFileSync(statePath(root), 'utf8'));
const editState = (root, change) => { const state = stateOf(root); change(state); writeJson(statePath(root), state); };
const byId = (state, id) => state.phases.find((phase) => phase.id === id);
const OPEN_RUN = { current: { id: 'R-0001', started_at: '2026-12-06T09:00:00.000Z', driver: null, heartbeat_at: null, skipped_reviewers: {}, review_counts: {} }, last_id: 1 };
const tree = (char) => char.repeat(40);

function riff(root, ...args) {
  const result = spawnSync(process.execPath, [path.join(REPOSITORY, 'riff', 'bin', 'riff.mjs'), ...args], {
    cwd: root, encoding: 'utf8',
    env: { ...process.env, HOME: path.join(root, '.home'), CODEX_HOME: path.join(root, '.home', '.codex'), RIFF_IDEAS_FILE: path.join(root, '.home', 'ideas.ndjson'), RIFF_HOME: testRiffHome(), RIFF_REVIEW_CLAUDE_BIN: path.join(root, '.home', 'fake-claude'), CLAUDECODE: '1' },
  });
  return { status: result.status, stdout: result.stdout, text: `${result.stdout}${result.stderr}` };
}
const ok = (root, ...args) => { const result = riff(root, ...args); assert.equal(result.status, 0, `riff ${args.join(' ')}: ${result.text}`); return result.stdout; };
const next = (root) => JSON.parse(ok(root, 'next', '--json'));
// The row of the transition table behind the action `riff next` prints.
const rowOf = (root) => decide(readFacts(root)).row;

const phase = (id, priority, depends_on = [], extra = {}) => ({ id, title: `Fixture ${id}`, outcome: `src/${id}.txt holds the ${id} note`, priority, depends_on, owns: [`src/${id}.txt`], done_when: [`src/${id}.txt names ${id}`], verify: [`test -f src/${id}.txt`], ...extra });

// A project whose roadmap holds `phases`, committed and synchronized.
function project(phases) {
  const root = lifecycleFixture();
  writeFileSync(path.join(root, 'ROADMAP.yaml'), YAML.stringify({ version: 1, project: { name: 'Fixture' }, phases }));
  git(root, 'add', '--', 'ROADMAP.yaml');
  assert.equal(gitCommit(root, '-m', 'Roadmap').status, 0);
  ok(root, 'wave', 'sync');
  return root;
}

// A review artifact as `riff review run` leaves it, its hash noted through the same function.
function artifact(root, name, candidate, status, findings = []) {
  const file = `.riff-data/reviews/${name}.json`;
  const runAt = new Date().toISOString();
  writeJson(path.join(root, file), { version: 1, candidate, type: 'functional', status, summary: 'Fixture review', reviewer: { id: 'claude:fixture-reviewer@medium', independent: true }, evidence: ['src/p01.txt:1 read'], findings, reviewedBy: 'riff review run', runAt });
  noteWrittenArtifact(root, file, { type: 'functional', candidate, runAt });
  return file;
}

// A background review job of the open run, as `riff review run --detach` leaves it: running (its process is this
// test's), or finished with the artifact it printed.
function backgroundJob(root, id, { phase: reviewed, candidate, file = null, status = 'pass' }) {
  const dir = path.join(root, '.riff-data', 'jobs', id);
  mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, 'job.json'), { id, kind: 'review', key: id, phases: [reviewed], types: ['functional'], candidate, head: null, args: ['review', 'run', '--type', 'functional', '--phase', reviewed, '--detach'], run: 'R-0001', started_at: '2026-12-06T10:00:00.000Z' });
  if (!file) { writeFileSync(path.join(dir, 'pid'), String(process.pid)); return; }
  writeFileSync(path.join(dir, 'out'), JSON.stringify({ reviews: [{ type: 'functional', phase: reviewed, artifact: file, status }] }));
  writeJson(path.join(dir, 'exit.json'), { code: 0, finished_at: '2026-12-06T10:05:00.000Z' });
}

const HIGH = (title) => [{ severity: 'HIGH', title, location: 'src/p01.txt:1', evidence: 'Seen in the diff.', recommendation: 'Fix it.' }];

// ---------- Criterion 1: the deferred queue holds every phase left ----------

test('when the deferred queue holds every phase left, riff next stops under T-24 naming each entry, set-aside phases included, and activates once they pass', () => {
  const root = project([phase('a', 'P1'), phase('b', 'P2', ['a']), phase('c', 'P2', ['b']), phase('d', 'P2'), phase('e', 'P2', ['d'])]);
  writeFileSync(path.join(root, 'proof.log'), 'checked\n');
  editState(root, (state) => {
    Object.assign(byId(state, 'a'), { status: 'completed', commit: git(root, 'rev-parse', 'HEAD') });
    // d stopped with a blocker kind: it is set aside with e, which depends on it.
    Object.assign(byId(state, 'd'), { status: 'parked', blockerKind: 'validation-failure', reason: 'Fixture stop' });
    state.deferred = [
      { id: 'V-0001', phase: 'a', check: 'The first real invoice has the right tax', needs: 'production', blocks: ['b'], status: 'open', evidence: null },
      { id: 'V-0002', phase: 'a', check: 'The vendor confirms the webhook', needs: 'third-party', blocks: ['c'], status: 'fail', evidence: { file: 'proof.log', sha256: 'f'.repeat(64), resolved_at: '2026-12-06T10:00:00.000Z' } },
    ];
    byId(state, 'b').deferredBlockedBy = ['V-0001'];
    byId(state, 'c').deferredBlockedBy = ['V-0002'];
    state.runs = OPEN_RUN;
  });
  const resolve = 'riff deferred resolve ID --evidence FILE --status pass|fail';

  // A phase set aside stands beside the held ones.
  const mixed = next(root);
  assert.deepEqual([rowOf(root), mixed.action, mixed.command], ['T-24', 'stop', null], JSON.stringify(mixed));
  assert.doesNotMatch(mixed.reason, /No row of the table/);
  assert.match(mixed.reason, /V-0001 \(open, needs production\) holds back b, c/);
  assert.match(mixed.reason, /V-0002 \(failed, needs a correction before it can pass; needs third-party\) holds back c/);
  assert.match(mixed.reason, /[Ss]et aside for this run: d parked \(validation-failure\) with e/);
  assert.ok(mixed.reason.includes(resolve), mixed.reason);

  // Without a phase set aside, the same stop names none.
  editState(root, (state) => { for (const id of ['d', 'e']) byId(state, id).status = 'skipped'; });
  const held = next(root);
  assert.deepEqual([rowOf(root), held.action], ['T-24', 'stop'], JSON.stringify(held));
  assert.doesNotMatch(held.reason, /[Ss]et aside/);
  assert.ok(held.reason.includes(resolve), held.reason);
  assert.notEqual(riff(root, 'finish', '--check').status, 0, 'finish --check refuses while an entry is open or failed');

  // Once the entry holding the first phase passes, the next call activates it.
  ok(root, 'deferred', 'resolve', 'V-0001', '--evidence', 'proof.log', '--status', 'pass');
  assert.deepEqual(next(root).command, ['wave', 'activate', 'b']);
  assert.notEqual(riff(root, 'finish', '--check').status, 0, 'V-0002 is still failed');
});

// ---------- Criterion 2: a background result made for an earlier candidate ----------

test('a finished background review its phase no longer waits for is passed over on every call, is never proof, and a matching one is offered as before', () => {
  const root = project([phase('a', 'P1'), phase('b', 'P2', ['a'])]);
  const [v1, v2] = [tree('1'), tree('2')];
  editState(root, (state) => { Object.assign(byId(state, 'a'), { status: 'completed', commit: git(root, 'rev-parse', 'HEAD') }); state.runs = OPEN_RUN; });
  // The review started on V1 finished after the phase moved on to V2.
  backgroundJob(root, '2026-12-06T10-00-00-000Z-review-1', { phase: 'a', candidate: v1, file: artifact(root, 'functional-v1', v1, 'pass') });

  // The phase has no pending review of that type: its V2 review was recorded blocking.
  const before = readFileSync(statePath(root));
  const first = next(root);
  assert.deepEqual([rowOf(root), first.command], ['T-09', ['wave', 'activate', 'b']], JSON.stringify(first));
  assert.deepEqual(next(root), first, 'the same answer on every call');
  assert.deepEqual(readFileSync(statePath(root)), before, 'riff next writes nothing');

  // Its pending tree isn't the reviewed one: V2 is still under review.
  editState(root, (state) => { byId(state, 'a').reviewPending = { types: ['functional'], tree: v2, at: '2026-12-06T10:01:00.000Z' }; });
  backgroundJob(root, '2026-12-06T10-01-00-000Z-review-2', { phase: 'a', candidate: v2 });
  const pending = next(root);
  assert.deepEqual([rowOf(root), pending.command], ['T-09', ['wave', 'activate', 'b']], JSON.stringify(pending));
  for (const candidate of [v1, v2]) assert.equal(proofVerdict(root, stateOf(root), { kind: 'functional', phase: byId(stateOf(root), 'a'), tree: candidate }).valid, false);

  // The review of V2 ends: its result matches the pending tree and type, and is offered for recording.
  const matching = artifact(root, 'functional-v2', v2, 'pass');
  backgroundJob(root, '2026-12-06T10-01-00-000Z-review-2', { phase: 'a', candidate: v2, file: matching });
  const offered = next(root);
  assert.deepEqual([rowOf(root), offered.action, offered.command], ['T-04', 'record', ['wave', 'complete', 'a', '--review', matching]], JSON.stringify(offered));
});

// ---------- Criteria 3 and 5: two background reviews fail between phases ----------

test('two background failures in a row leave both correction phases staged, committed before any activation, naming the reviewed tree; an owner edit is never staged', () => {
  const root = project([phase('p01', 'P1'), phase('p02', 'P1'), phase('p03', 'P2')]);
  const trees = { p01: tree('a'), p02: tree('b'), p03: tree('c') };
  editState(root, (state) => {
    for (const id of ['p01', 'p02', 'p03']) {
      // The validation of the commit differs from the reviewed tree, as when only planning documents changed.
      Object.assign(byId(state, id), { status: 'completed', commit: git(root, 'rev-parse', 'HEAD'), validation: { status: 'pass', candidate: tree('9') } });
      if (id !== 'p03') byId(state, id).reviewPending = { types: ['functional'], tree: trees[id], at: '2026-12-06T10:00:00.000Z' };
    }
    state.runs = OPEN_RUN;
  });
  backgroundJob(root, '2026-12-06T10-00-00-000Z-review-1', { phase: 'p01', candidate: trees.p01, file: artifact(root, 'functional-p01', trees.p01, 'fail', HIGH('The p01 note lacks its date')), status: 'fail' });
  backgroundJob(root, '2026-12-06T10-00-01-000Z-review-2', { phase: 'p02', candidate: trees.p02, file: artifact(root, 'functional-p02', trees.p02, 'fail', HIGH('The p02 note lacks its author')), status: 'fail' });

  const actions = [];
  for (let step = 0; step < 4; step += 1) {
    const action = next(root);
    actions.push(action);
    if (action.action === 'commit') break;
    ok(root, ...action.command);
  }
  assert.deepEqual(actions.map((action) => [action.action, action.phase]), [['record', 'p01'], ['record', 'p02'], ['sync', null], ['commit', 'p04']], JSON.stringify(actions));
  assert.match(actions.at(-1).reason, /p04, p05/);
  const corrections = YAML.parse(readFileSync(path.join(root, 'ROADMAP.yaml'), 'utf8')).phases.filter((item) => item.generated === true);
  assert.deepEqual(corrections.map((item) => [item.id, item.corrects]), [['p04', 'p01'], ['p05', 'p02']]);
  // Criterion 5: each review was the last one pending of its phase, and the outcome names the tree it read.
  assert.match(corrections[0].outcome, new RegExp(`on tree ${trees.p01.slice(0, 12)}`));
  assert.match(corrections[1].outcome, new RegExp(`on tree ${trees.p02.slice(0, 12)}`));
  assert.equal(git(root, 'diff', '--name-only'), '', 'nothing of the roadmap is left unstaged');
  assert.equal(git(root, 'diff', '--cached', '--name-only'), 'ROADMAP.yaml');
  assert.equal(gitCommit(root, '-m', 'Correction phases p04 and p05').status, 0);
  assert.deepEqual(next(root).command, ['wave', 'activate', 'p04']);

  // An edit the owner made by hand is never staged with a generated correction: the behavior is today's.
  writeFileSync(path.join(root, 'ROADMAP.yaml'), `${readFileSync(path.join(root, 'ROADMAP.yaml'), 'utf8')}# A note the owner added by hand.\n`);
  editState(root, (state) => { byId(state, 'p03').reviewPending = { types: ['functional'], tree: trees.p03, at: '2026-12-06T10:00:00.000Z' }; });
  backgroundJob(root, '2026-12-06T10-00-02-000Z-review-3', { phase: 'p03', candidate: trees.p03, file: artifact(root, 'functional-p03', trees.p03, 'fail', HIGH('The p03 note lacks its title')), status: 'fail' });
  const third = next(root);
  assert.deepEqual([third.action, third.phase], ['record', 'p03'], JSON.stringify(third));
  ok(root, ...third.command);
  assert.equal(git(root, 'diff', '--cached', '--name-only'), '', 'the roadmap with the owner edit stays unstaged');
  assert.match(readFileSync(path.join(root, 'ROADMAP.yaml'), 'utf8'), /# A note the owner added by hand\.[\s\S]*id: p06|id: p06[\s\S]*# A note the owner added by hand\./);
});

// ---------- Criterion 4: reviewer updates while the state lock is busy ----------

const RUN_MODULE = pathToFileURL(path.join(REPOSITORY, 'riff', 'lib', 'run.mjs')).href;

// Runs `call` of riff/lib/run.mjs for `profile` in a process of its own, as a reviewer that ends does.
function reviewerUpdate(root, call, profile) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `import { ${call} } from ${JSON.stringify(RUN_MODULE)}; ${call}(${JSON.stringify(root)}, ${JSON.stringify(profile)});`], { stdio: 'ignore' });
  return new Promise((resolve) => { child.once('exit', resolve); });
}

test('a count and a timeout exclusion that arrive while the lock is busy both stay, steer reviewer selection before the merge, merge at the next update, and a closed run leaves nothing counted', async () => {
  const root = project([{ id: 'a', title: 'Fixture a', outcome: 'README announces the feature', priority: 'P2', depends_on: [], done_when: ['README contains feature'] }]);
  writeFileSync(path.join(root, '.home', 'fake-claude'), FAKE);
  chmodSync(path.join(root, '.home', 'fake-claude'), 0o755);
  writeFileSync(path.join(root, '.home', 'fake-plan.json'), '{}');
  const config = JSON.parse(readFileSync(path.join(root, '.riff-data', 'config.json'), 'utf8'));
  writeJson(path.join(root, '.riff-data', 'config.json'), { ...config, reviewers: {
    roles: { functional: ['fixture-once', 'fixture-slow', 'fixture-third'].map((model) => ({ via: 'claude', model })) },
    budget: { 'claude:fixture-once': { max: 1, per: 'run' } },
  } });
  ok(root, 'wave', 'activate', 'a');
  writeFileSync(path.join(root, 'README.md'), 'feature\n');
  git(root, 'add', '--', 'README.md');
  ok(root, 'wave', 'validate', 'a', '--run', '--command', JSON.stringify([process.execPath, '-e', 'process.exit(0)']), '--paths', '["README.md"]');

  // The test holds the state lock, as a long validation does, while two reviewers end at the same moment.
  const lock = path.join(root, '.riff-data', 'write.lock');
  writeFileSync(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  await Promise.all([reviewerUpdate(root, 'noteReview', 'claude:fixture-once'), reviewerUpdate(root, 'noteReviewerTimeout', 'claude:fixture-slow')]);
  const folder = pathsFor(root).runUpdates;
  const pending = readdirSync(folder).sort();
  assert.equal(pending.length, 2, 'one file per update, both kept');
  const copies = pending.map((name) => [name, readFileSync(path.join(folder, name))]);
  assert.deepEqual(stateOf(root).runs.current.review_counts, {}, 'nothing merged yet');
  const seen = openRunQuietly(root);
  assert.deepEqual([seen.review_counts, seen.skipped_reviewers], [{ 'claude:fixture-once': 1 }, { 'claude:fixture-slow': 'skipped-after-timeout' }]);
  unlinkSync(lock);

  // The pilot names the review; selection skips the profile whose one call is used and the one that timed out.
  const review = next(root);
  assert.deepEqual(review.command, ['review', 'run', '--type', 'functional', '--phase', 'a'], JSON.stringify(review));
  const result = JSON.parse(ok(root, ...review.command));
  assert.equal(result.reviewer.requested_model, 'fixture-third', JSON.stringify(result.reviewer));
  assert.deepEqual(result.reviewer.skipped, [{ id: 'claude:fixture-once@medium', reason: 'budget' }, { id: 'claude:fixture-slow@medium', reason: 'skipped-after-timeout' }]);
  assert.deepEqual(readFileSync(path.join(root, '.home', 'fake-calls.log'), 'utf8').trim().split('\n').map((line) => line.split(' ')[0]), ['claude:fixture-third']);
  // The count of that review, made under the lock, merged the pending files and removed them.
  assert.deepEqual(stateOf(root).runs.current.review_counts, { 'claude:fixture-once': 1, 'claude:fixture-third': 1 });
  assert.deepEqual(stateOf(root).runs.current.skipped_reviewers, { 'claude:fixture-slow': 'skipped-after-timeout' });
  assert.deepEqual(readdirSync(folder), []);

  // Files a closed run left behind are never counted in the next run, and the next update removes them.
  ok(root, 'run', 'close');
  for (const [name, bytes] of copies) writeFileSync(path.join(folder, name), bytes);
  ok(root, 'wave', 'resume', 'a');
  const reopened = openRunQuietly(root);
  assert.equal(reopened.id, 'R-0002');
  assert.deepEqual([reopened.review_counts, reopened.skipped_reviewers], [{}, {}]);
  noteReview(root, 'claude:fixture-third');
  assert.deepEqual(stateOf(root).runs.current.review_counts, { 'claude:fixture-third': 1 });
  assert.deepEqual(readdirSync(folder), []);
});

// ---------- Criterion 5: a contract decision names a file only as a whole path ----------

test('a contract decision names a file only as a whole path, in the shared function and in the pilot', async () => {
  const { namesPath } = await import('../riff/lib/core/paths.mjs');
  assert.equal(typeof namesPath, 'function', 'core/paths.mjs exports namesPath');
  const CASES = [
    ['data.txt documents the flag', 'a.txt', false],
    ['docs/a.txt documents the flag', 'a.txt', false],
    ['a.txt.bak is a backup', 'a.txt', false],
    ['a.txt documents the flag', 'a.txt', true],
    ['the flag is documented in `a.txt`.', 'a.txt', true],
    ['see "a.txt", then (a.txt): both', 'a.txt', true],
    ['docs/a.txt documents the flag', 'docs/a.txt', true],
  ];
  for (const [note, file, expected] of CASES) assert.equal(namesPath(note, file), expected, `${file} in "${note}"`);

  // The pilot counts in the candidate only the files a decision names as a whole path.
  const facts = {
    errors: [], stateDir: '.riff-data',
    state: { version: 1, phases: [{ id: 'a', title: 'a', priority: 'P1', status: 'active', depends_on: [], owns: ['src/a.txt'], done_when: ['a works'], verify: ['test -f src/a.txt'], baseCommit: 'base', expectRed: { red: [] },
      decisions: [{ type: 'contract', note: 'data.txt and docs/a.txt document the flag', source: 'agent' }] }], activeWave: { phase: 'a' }, runs: OPEN_RUN, deferred: [] },
    roadmap: { changed: false, refused: null, generatedStaged: [] }, contract: null, discovery: { enrolled: false, error: null }, access: { state: 'unknown', missing: [] }, driver: null, jobs: [], lostReviews: [],
    git: { head: 'base', headTree: tree('b'), staged: tree('c'), unstaged: [] }, maxFailedRounds: 2, pendingIntegration: [], end: null, stoppedWork: [],
    phases: { a: { baseTree: tree('b'), changed: ['src/a.txt', 'a.txt'], verify: { commands: 1, neverRed: [] }, validation: { exact: false, valid: false }, reviews: { functional: { valid: false, pending: false, failedOnStaged: false, failedRounds: 0 }, security: { valid: false, pending: false, failedOnStaged: false, failedRounds: 0 } }, stagedProof: 'validation', headProof: 'validation', retryAt: null, improvementNeeded: false, background: false } },
  };
  assert.match(decide(facts).reason, /files outside the owned paths of the active phases \(a\.txt\)/);
  facts.state.phases[0].decisions.push({ type: 'contract', note: 'a.txt documents the flag', source: 'agent' });
  assert.deepEqual(decide(facts).command?.slice(0, 3), ['wave', 'validate', 'a']);
});
