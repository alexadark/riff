import assert from 'node:assert/strict';
import test from 'node:test';
import { calls, cleanup, commit, enroll, fixture, git, ok, plan, read, record, rejected, review, validatedCandidate, write } from './helpers/reviewers.mjs';

test.after(cleanup);

test('a functional review from Sol produces an artifact the existing wave review command accepts', () => {
  const root = fixture();
  validatedCandidate(root);
  const result = review(root, '--type', 'functional');
  assert.equal(result.status, 'pass');
  assert.equal(result.reviewer.id, 'codex:gpt-6.1-sol@medium');
  assert.equal(result.reviewer.sameFamily, false);
  assert.equal(result.reviewer.cli, 'codex-cli 0.0.0-fake');
  assert.deepEqual(result.reviewer.skipped, []);
  assert.deepEqual(calls(root), ['codex:gpt-6.1-sol prompt-ok']);
  const recorded = record(root, result.record);
  assert.equal(recorded.status, 0, recorded.text);
  const receipt = read(root, '.riff-data/receipts/a-functional.json');
  assert.equal(receipt.reviewer.id, 'codex:gpt-6.1-sol@medium');
  assert.equal(receipt.model, 'codex:gpt-6.1-sol');
});

test('several review types run in parallel and each artifact is recordable; an unknown type is refused', () => {
  const root = fixture();
  validatedCandidate(root);
  const { reviews: results } = review(root, '--type', 'functional,security');
  assert.deepEqual(results.map((result) => [result.type, result.status, result.reviewer.id]), [
    ['functional', 'pass', 'codex:gpt-6.1-sol@medium'],
    ['security', 'pass', 'codex:gpt-6.1-sol@high'],
  ]);
  assert.equal(calls(root).length, 2);
  for (const result of results) {
    const recorded = record(root, result.record);
    assert.equal(recorded.status, 0, recorded.text);
  }
  rejected(root, /one or more of/, 'review', 'run', '--type', 'functional,style');
});

test('the phases of a batch are reviewed in parallel, each on its own owned paths', () => {
  const root = fixture();
  write(root, 'ROADMAP.yaml', { version: 1, project: { name: 'Fixture' }, phases: ['a', 'b'].map((id) => ({ id, title: `Fixture ${id}`, outcome: `${id} works`, priority: 'P2', depends_on: [], owns: [`src/${id}`] })) });
  git(root, 'add', '--', 'ROADMAP.yaml');
  commit(root, 'Batch roadmap');
  ok(root, 'wave', 'sync');
  ok(root, 'wave', 'activate', 'a');
  ok(root, 'wave', 'activate', 'b');
  for (const id of ['a', 'b']) write(root, `src/${id}/feature.txt`, `${id}\n`);
  git(root, 'add', '--', 'src');
  for (const id of ['a', 'b']) ok(root, 'wave', 'validate', id, '--run', '--command', JSON.stringify([process.execPath, '-e', '0']), '--paths', '["src"]');
  const { reviews: results } = review(root, '--type', 'functional', '--phase', 'a,b');
  assert.deepEqual(results.map((result) => [result.phase, result.status]), [['a', 'pass'], ['b', 'pass']]);
  for (const result of results) assert.equal(record(root, result.record).status, 0);
  assert.equal(read(root, '.riff-data/receipts/b-functional.json').status, 'pass');
});

test('a blocking finding fails the review even when the model says pass, without falling back or parking the phase, and the unchanged candidate cannot be re-reviewed', () => {
  const root = fixture();
  plan(root, { 'codex:gpt-6.1-sol': 'pass-with-high' });
  validatedCandidate(root);
  const result = review(root, '--type', 'security');
  assert.equal(result.status, 'fail');
  assert.equal(result.reviewer.id, 'codex:gpt-6.1-sol@high');
  assert.deepEqual(result.reviewer.skipped, []);
  assert.equal(calls(root).length, 1);
  assert.match(result.record, /--severity HIGH --what-could-happen/);
  const recorded = record(root, result.record.replace(/'<[^']*>'/g, "'Fixture detail'"));
  assert.equal(recorded.status, 0, recorded.text);
  assert.equal(read(root, '.riff-data/state.json').phases[0].status, 'active');
  rejected(root, /failed on this unchanged candidate/, 'review', 'run', '--type', 'security');
  assert.equal(calls(root).length, 1);
});

test('discovery and delivery artifacts are accepted by their record commands, and a third failed dossier round is refused', () => {
  const root = fixture();
  enroll(root);
  plan(root, { 'codex:gpt-6.1-sol': 'pass-with-high' });
  for (let round = 1; round <= 2; round += 1) {
    const failed = review(root, '--type', 'discovery');
    assert.equal(failed.status, 'fail');
    assert.equal(record(root, failed.record).status, 0);
    write(root, 'PROJECT.md', `Fixture contract revision ${round}\n`);
    ok(root, 'discovery', 'snapshot');
  }
  rejected(root, /2 dossier review rounds failed/, 'review', 'run', '--type', 'discovery');
  const fresh = fixture();
  enroll(fresh);
  const passed = review(fresh, '--type', 'discovery');
  assert.equal(record(fresh, passed.record).status, 0);
  ok(fresh, 'discovery', 'check');
  git(fresh, 'add', '--', 'docs/specs/readiness.json');
  commit(fresh, 'Dossier');
  rejected(fresh, /unfinished phases remain/, 'review', 'run', '--type', 'delivery');
  validatedCandidate(fresh);
  assert.equal(record(fresh, review(fresh, '--type', 'functional').record).status, 0);
  commit(fresh);
  ok(fresh, 'wave', 'checkpoint', 'a', '--summary', 'Feature verified', '--next', 'Verify delivery');
  write(fresh, '.riff-data/a-improvements.json', []);
  ok(fresh, 'improve', 'record', '--phase', 'a', '--file', '.riff-data/a-improvements.json');
  ok(fresh, 'wave', 'complete', 'a', '--commit', 'HEAD');
  const delivery = review(fresh, '--type', 'delivery');
  assert.equal(delivery.reviewer.id, 'codex:gpt-6.1-sol@high');
  const recorded = record(fresh, delivery.record);
  assert.equal(recorded.status, 0, recorded.text);
  assert.equal(read(fresh, '.riff-data/state.json').deliveryReview.reviewer.id, 'codex:gpt-6.1-sol@high');
});
