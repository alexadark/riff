import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { calls, cleanup, cli, commit, enroll, fixture, git, ok, plan, read, record, rejected, review, validatedCandidate, write } from './helpers/reviewers.mjs';

test.after(cleanup);

test('a functional review from the default reviewer produces an artifact the existing wave review command accepts', () => {
  const root = fixture();
  validatedCandidate(root);
  const result = review(root, '--type', 'functional');
  assert.equal(result.status, 'pass');
  assert.equal(result.reviewer.id, 'agy:gemini-4-neon-high@high');
  assert.equal(result.reviewer.sameFamily, false);
  assert.equal(result.reviewer.cli, '0.0.0-fake');
  assert.deepEqual(result.reviewer.skipped, []);
  assert.deepEqual(calls(root), ['agy:gemini-4-neon-high prompt-ok']);
  const recorded = record(root, result.record);
  assert.equal(recorded.status, 0, recorded.text);
  const receipt = read(root, '.riff-data/receipts/a-functional.json');
  assert.equal(receipt.reviewer.id, 'agy:gemini-4-neon-high@high');
  assert.equal(receipt.model, 'agy:gemini-4-neon-high');
});

test('several review types run in parallel and each artifact is recordable; an unknown type is refused', () => {
  const root = fixture();
  validatedCandidate(root);
  const { reviews: results } = review(root, '--type', 'functional,security');
  assert.deepEqual(results.map((result) => [result.type, result.status, result.reviewer.id]), [
    ['functional', 'pass', 'agy:gemini-4-neon-high@high'],
    ['security', 'pass', 'agy:gemini-4-neon-high@high'],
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
  plan(root, { 'agy:gemini-4-neon-high': 'pass-with-high' });
  validatedCandidate(root);
  const result = review(root, '--type', 'security');
  assert.equal(result.status, 'fail');
  assert.equal(result.reviewer.id, 'agy:gemini-4-neon-high@high');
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
  plan(root, { 'agy:gemini-4-neon-high': 'pass-with-high' });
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
  assert.equal(delivery.reviewer.id, 'agy:gemini-4-neon-high@high');
  const recorded = record(fresh, delivery.record);
  assert.equal(recorded.status, 0, recorded.text);
  assert.equal(read(fresh, '.riff-data/state.json').deliveryReview.reviewer.id, 'agy:gemini-4-neon-high@high');
});

// A reviewer CLI that, while it reviews, lets another process take the state lock: it writes the lock of the
// process named in holder.pid, then answers as the stand-in reviewer.
const LOCK_TAKING_REVIEWER = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const dir = path.dirname(process.argv[1]);
const args = process.argv.slice(2);
// The default reviewer CLI reviews in the folder it is started in, with the prompt as its --print value.
if (args.some((arg) => arg.startsWith('--print='))) {
  fs.writeFileSync(path.join(process.cwd(), '.riff-data', 'write.lock'), JSON.stringify({ pid: Number(fs.readFileSync(path.join(dir, 'holder.pid'), 'utf8')), at: new Date().toISOString() }));
}
const result = spawnSync(path.join(dir, 'fake-agy'), args, { stdio: ['ignore', 'inherit', 'inherit'] });
process.exit(result.status ?? 1);
`;

test('review run records the hash of its artifact in the state, and when the lock stays busy it still prints the verdict, exits 75 and the artifact records later', async () => {
  const root = fixture();
  validatedCandidate(root);
  const first = review(root, '--type', 'functional');
  const hash = createHash('sha256').update(readFileSync(path.join(root, first.artifact))).digest('hex');
  assert.deepEqual(read(root, '.riff-data/state.json').review_artifacts[hash], { file: first.artifact, type: 'functional', candidate: git(root, 'write-tree'), runAt: read(root, first.artifact).runAt });
  assert.deepEqual(readdirSync(path.join(root, '.riff-data/pending-review-hashes')), []);
  // No open run, so nothing but the end of the review needs the lock.
  ok(root, 'run', 'close');
  write(root, '.fixture-home/lock-taking-agy', LOCK_TAKING_REVIEWER);
  chmodSync(path.join(root, '.fixture-home/lock-taking-agy'), 0o755);
  const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' });
  const exited = once(holder, 'exit');
  let busy;
  try {
    write(root, '.fixture-home/holder.pid', String(holder.pid));
    // The child `riff review run` starts for each review; the parent passes its result through.
    busy = cli(root, { RIFF_REVIEW_CHILD: '1', RIFF_REVIEW_AGY_BIN: path.join(root, '.fixture-home/lock-taking-agy') }, 'review', 'run', '--type', 'functional');
  } finally { holder.kill(); }
  await exited;
  assert.equal(busy.status, 75, busy.text);
  const result = JSON.parse(busy.stdout);
  assert.equal(result.status, 'pass');
  assert.equal(result.lock, 'busy');
  assert.match(result.record, /^riff wave review a --type functional --status pass /);
  assert.match(result.note, /RIFF was busy/);
  const pendingHash = createHash('sha256').update(readFileSync(path.join(root, result.artifact))).digest('hex');
  assert.equal(read(root, '.riff-data/state.json').review_artifacts[pendingHash], undefined);
  assert.equal(existsSync(path.join(root, '.riff-data/pending-review-hashes', `${pendingHash}.json`)), true);
  assert.match(readFileSync(path.join(root, '.riff-data/events.ndjson'), 'utf8'), /"type":"review_run".*"lockBusy":true/);
  const recorded = record(root, result.record);
  assert.equal(recorded.status, 0, recorded.text);
  assert.equal(read(root, '.riff-data/state.json').review_artifacts[pendingHash].type, 'functional');
  assert.equal(read(root, '.riff-data/receipts/a-functional.json').evidence.hash, pendingHash);
});
