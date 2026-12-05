import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { validateVerifyLater, verifyLaterItems } from '../riff/lib/deferred.mjs';
import { selectParallelBatch, selectReadyPhase } from '../riff/lib/phase-selection.mjs';
import { cleanup, fixturePhase, gitCommit, improvementPass, lifecycleFixture, proofFile, REPOSITORY, roadmapFixture, runCli, runCliFailure, writeJson } from './helpers/cli.mjs';

test.after(cleanup);

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const stateOf = (root) => JSON.parse(readFileSync(path.join(root, '.riff-data', 'state.json'), 'utf8'));
const eventsOf = (root, type) => readFileSync(path.join(root, '.riff-data', 'events.ndjson'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.type === type);

// Builds phase `id` the way a run does: validation, a passing functional review, the improvement pass, a commit.
function buildPhase(root, id, files = ['ROADMAP.yaml']) {
  runCli(root, 'wave', 'activate', id);
  git(root, 'add', '--', ...files);
  runCli(root, 'wave', 'validate', id, '--run', '--command', JSON.stringify(['node', '-e', 'console.log("pass")']), '--paths', JSON.stringify(files));
  const proof = proofFile(root, 'functional', git(root, 'write-tree'));
  runCli(root, 'wave', 'review', id, '--type', 'functional', '--status', 'pass', '--summary', 'Reviewed', '--evidence', proof);
  improvementPass(root, id);
  assert.equal(gitCommit(root, '--allow-empty', '-m', `Build ${id}`).status, 0);
}

const LATER = [
  { check: 'The first real invoice has the right tax', needs: 'production', blocks: ['c'] },
  { check: 'The vendor confirms the webhook', needs: 'third-party' },
];

test('verify_later items are validated with the phase and field at fault, and blocked phases leave selection', () => {
  const known = new Set(['a', 'b', 'c']);
  assert.deepEqual(validateVerifyLater('a', undefined, known), []);
  assert.deepEqual(validateVerifyLater('a', LATER, known), [{ ...LATER[0] }, { ...LATER[1], blocks: [] }]);
  for (const [value, message] of [
    [{ check: 'x', needs: 'human' }, /phase a: verify_later must be a list/],
    [[{ needs: 'human' }], /phase a: verify_later\[0\]\.check must be a non-empty string/],
    [[{ check: 'x', needs: 'staging' }], /phase a: verify_later\[0\]\.needs must be one of production, third-party, human/],
    [[{ check: 'x', needs: 'human', blocks: 'c' }], /phase a: verify_later\[0\]\.blocks must be a list of phase ids/],
    [[{ check: 'x', needs: 'human' }, { check: 'y', needs: 'human', blocks: ['z'] }], /phase a: verify_later\[1\]\.blocks names z, which isn't a phase of ROADMAP\.yaml/],
    [[{ check: 'x', needs: 'human', owner: 'me' }], /phase a: verify_later\[0\]\.owner isn't a field of a verify_later item/],
  ]) assert.throws(() => validateVerifyLater('a', value, known), message);

  // A blocked phase must depend on the source, directly or through other phases, or it could start before the entry opens.
  const dependsOn = new Map([['a', []], ['b', ['a']], ['c', ['b']], ['d', []]]);
  assert.deepEqual(validateVerifyLater('a', [{ check: 'x', needs: 'human', blocks: ['b', 'c'] }], new Set(dependsOn.keys()), dependsOn)[0].blocks, ['b', 'c']);
  assert.throws(() => validateVerifyLater('a', [{ check: 'x', needs: 'human', blocks: ['c', 'd'] }], new Set(dependsOn.keys()), dependsOn),
    /phase a: verify_later\[0\]\.blocks names d, which doesn't depend on a directly or through other phases; add a to the depends_on of d/);

  // This repository's own roadmap carries one item for P-026; a build instruction relies on it.
  assert.deepEqual(verifyLaterItems(REPOSITORY, 'P-026').map((item) => item.needs), ['third-party']);

  const phases = [
    { id: 'b', status: 'ready', priority: 'P2', owns: ['b'] },
    { id: 'c', status: 'ready', priority: 'P0', owns: ['c'], deferredBlockedBy: ['V-0001'] },
  ];
  assert.equal(selectReadyPhase(phases).id, 'b');
  assert.deepEqual(selectParallelBatch(phases).map((phase) => phase.id), ['b']);
});

test('wave complete opens one entry per item once, and the blocked phase waits while the others go on', () => {
  const root = lifecycleFixture();
  roadmapFixture(root, [{ ...fixturePhase('a', 'P1'), verify_later: LATER }, fixturePhase('b', 'P2', ['a']), fixturePhase('c', 'P0', ['a'])]);
  buildPhase(root, 'a');
  const output = runCli(root, 'wave', 'complete', 'a', '--commit', 'HEAD');
  assert.match(output, /^Deferred: V-0001 opened for a, needs production, blocks c: The first real invoice has the right tax$/m);
  assert.match(output, /^Deferred: V-0002 opened for a, needs third-party: The vendor confirms the webhook$/m);
  assert.match(output, /^Next ready: b$/m);
  const state = stateOf(root);
  assert.deepEqual(state.deferred, [
    { id: 'V-0001', phase: 'a', check: LATER[0].check, needs: 'production', blocks: ['c'], status: 'open', evidence: null },
    { id: 'V-0002', phase: 'a', check: LATER[1].check, needs: 'third-party', blocks: [], status: 'open', evidence: null },
  ]);
  assert.deepEqual(eventsOf(root, 'deferred_opened').map(({ id, phase, needs }) => ({ id, phase, needs })), [{ id: 'V-0001', phase: 'a', needs: 'production' }, { id: 'V-0002', phase: 'a', needs: 'third-party' }]);

  // Running the command again opens nothing; after a cut that lost the entries, they open once.
  assert.equal(runCli(root, 'wave', 'complete', 'a', '--commit', 'HEAD'), 'a already completed.\n');
  const cut = stateOf(root);
  cut.deferred = [cut.deferred[0]];
  writeJson(path.join(root, '.riff-data', 'state.json'), cut);
  assert.match(runCli(root, 'wave', 'complete', 'a', '--commit', 'HEAD'), /V-0002 opened/);
  runCli(root, 'wave', 'complete', 'a', '--commit', 'HEAD');
  assert.deepEqual(stateOf(root).deferred.map((entry) => entry.id), ['V-0001', 'V-0002']);
  assert.equal(eventsOf(root, 'deferred_opened').length, 3);

  const selected = JSON.parse(runCli(root, 'wave', 'select'));
  assert.equal(selected.id, 'b', 'c has the higher priority but waits for V-0001');
  assert.match(runCliFailure(root, 'wave', 'activate', 'c'), /c waits for the deferred check V-0001; see riff deferred list/);
  assert.match(runCli(root, 'deferred', 'list'), /^V-0001 open {2}a {2}needs production {2}blocks c {2}The first real invoice has the right tax$/m);
});

test('deferred resolve closes an entry with its proof, and a failed entry keeps blocking as needing a correction', () => {
  const root = lifecycleFixture();
  roadmapFixture(root, [{ ...fixturePhase('a', 'P1'), verify_later: [LATER[0]] }, fixturePhase('c', 'P0', ['a'])]);
  buildPhase(root, 'a');
  runCli(root, 'wave', 'complete', 'a', '--commit', 'HEAD');
  writeFileSync(path.join(root, 'invoice.log'), 'tax 20%\n');

  assert.match(runCliFailure(root, 'deferred', 'resolve', 'V-0001', '--evidence', 'missing.log', '--status', 'pass'), /evidence file missing\.log doesn't exist/);
  assert.match(runCliFailure(root, 'deferred', 'resolve', 'V-0001', '--evidence', 'invoice.log', '--status', 'maybe'), /--status must be pass or fail/);
  assert.match(runCliFailure(root, 'deferred', 'resolve', 'V-0009', '--evidence', 'invoice.log', '--status', 'pass'), /unknown deferred entry V-0009/);

  runCli(root, 'deferred', 'resolve', 'V-0001', '--evidence', 'invoice.log', '--status', 'fail');
  assert.match(runCli(root, 'deferred', 'list'), /^V-0001 failed, needs a correction {2}a {2}needs production {2}blocks c/m);
  assert.match(runCli(root, 'wave', 'select'), /No phase is ready/);

  runCli(root, 'deferred', 'resolve', 'V-0001', '--evidence', 'invoice.log', '--status', 'pass');
  const [entry] = stateOf(root).deferred;
  assert.equal(entry.status, 'pass');
  assert.equal(entry.evidence.file, 'invoice.log');
  assert.match(entry.evidence.sha256, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(entry).includes('tax 20%'), 'the evidence content is never stored');
  assert.equal(JSON.parse(runCli(root, 'wave', 'select')).id, 'c');
  assert.equal(stateOf(root).phases.find((phase) => phase.id === 'c').deferredBlockedBy, undefined);
  assert.deepEqual(eventsOf(root, 'deferred_resolved').map(({ id, phase, needs, status }) => ({ id, phase, needs, status })), [{ id: 'V-0001', phase: 'a', needs: 'production', status: 'fail' }, { id: 'V-0001', phase: 'a', needs: 'production', status: 'pass' }]);
  assert.match(runCliFailure(root, 'deferred', 'resolve', 'V-0001', '--evidence', 'invoice.log', '--status', 'fail'), /V-0001 already passed/);
});

test('finish --check lists open entries, end-of-run gestures and withdrawn permissions in one block, and fails while an entry is open', () => {
  const root = lifecycleFixture();
  writeJson(path.join(root, 'docs', 'specs', 'run-contract.json'), {
    version: 1,
    permissions: { production_deploy: false, preview_deploy: false },
    human_gestures: [{ id: 'G-001', when: 'end-of-run', what: 'Rotate the staging key' }, { id: 'G-002', when: 'before-launch', what: 'Create the account' }],
  });
  roadmapFixture(root, [{ ...fixturePhase('a', 'P1'), verify_later: [LATER[1]] }]);
  buildPhase(root, 'a', ['ROADMAP.yaml', 'docs/specs/run-contract.json']);
  runCli(root, 'wave', 'complete', 'a', '--commit', 'HEAD');
  appendFileSync(path.join(root, '.riff-data', 'events.ndjson'), `${JSON.stringify({ at: '2026-12-05T00:00:00Z', type: 'deploy_held_back', phase: 'a', permission: 'production_deploy' })}\n`);

  const list = [
    '- V-0001 open, needs third-party, from a: The vendor confirms the webhook',
    '- Gesture G-001 (end of run): Rotate the staging key',
    '- Permission preview_deploy withdrawn',
    '- Permission production_deploy withdrawn: held back deploy_held_back (a)',
  ];
  const refused = runCliFailure(root, 'finish', '--check');
  assert.match(refused, /1 deferred entry is still open/);
  assert.ok(refused.includes(list.join('\n')), refused);
  assert.doesNotMatch(refused, /Create the account/);
  assert.equal(stateOf(root).runs?.current?.id, 'R-0001', 'a refused check leaves the run open');

  writeFileSync(path.join(root, 'vendor.log'), 'confirmed\n');
  appendFileSync(path.join(root, '.git', 'info', 'exclude'), '\nvendor.log\n');
  runCli(root, 'deferred', 'resolve', 'V-0001', '--evidence', 'vendor.log', '--status', 'pass');
  const passed = runCli(root, 'finish', '--check');
  assert.match(passed, /End-of-run list \(3\):\n- Gesture G-001 \(end of run\): Rotate the staging key\n- Permission preview_deploy withdrawn\n- Permission production_deploy withdrawn: held back deploy_held_back \(a\)\n/);
  assert.match(passed, /Closed run R-0001\./);
});

test('a roadmap without verify_later completes, selects and finishes as before', () => {
  const root = lifecycleFixture();
  roadmapFixture(root, [fixturePhase('a', 'P1')]);
  buildPhase(root, 'a');
  const head = git(root, 'rev-parse', 'HEAD');
  assert.equal(runCli(root, 'wave', 'complete', 'a', '--commit', 'HEAD'), `a completed at ${head.slice(0, 12)}.\nNo further phase is ready.\n`);
  const state = stateOf(root);
  assert.ok(!('deferred' in state));
  assert.ok(!('deferredBlockedBy' in state.phases[0]));
  assert.equal(eventsOf(root, 'deferred_opened').length, 0);
  assert.equal(runCli(root, 'finish', '--check'), `Ready for explicit Git finalization at ${head}.\nNo push, merge or deployment performed.\nFinal report: .riff-data/final-reports/R-0001.md\nClosed run R-0001.\n`);
  assert.equal(runCli(root, 'deferred', 'list'), 'The deferred queue is empty.\n');
});
