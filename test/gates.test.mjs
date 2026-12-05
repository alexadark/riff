import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CLI, cleanup, commit, enroll, fixture, git, ok, read, record, rejected, review, validatedCandidate, write } from './helpers/reviewers.mjs';

test.after(cleanup);

const LOCK_MODULE = fileURLToPath(new URL('../riff/lib/core/lock.mjs', import.meta.url));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const refusedWith = (root, pattern, command) => {
  const result = record(root, command);
  assert.notEqual(result.status, 0, result.text);
  assert.match(result.text, pattern);
};
const NOT_RECORDED = /SHA-256 is not recorded/;
const OTHER_CANDIDATE = /needs current candidate/;

// A review file made without `riff review run`, shaped like one of its artifacts.
function handWritten(root, type, candidate) {
  const file = `.riff-data/reviews/${type}-hand-written.json`;
  write(root, file, { version: 1, candidate, type, status: 'pass', summary: 'Looks done.', reviewer: { id: 'fixture-cli:fixture-model@high', independent: true }, evidence: ['Read the code.'], findings: [], reviewedBy: 'riff review run', runAt: new Date().toISOString() });
  return file;
}

// The edited artifact is refused, and the same file restored byte for byte is accepted.
function editedThenRestored(root, result) {
  const original = readFileSync(path.join(root, result.artifact));
  write(root, result.artifact, { ...JSON.parse(original), summary: 'Edited after the review.' });
  refusedWith(root, NOT_RECORDED, result.record);
  writeFileSync(path.join(root, result.artifact), original);
  const recorded = record(root, result.record);
  assert.equal(recorded.status, 0, recorded.text);
}

test('wave review accepts only an artifact riff review run wrote for this candidate, unchanged', () => {
  const root = fixture();
  validatedCandidate(root);
  const earlier = review(root, '--type', 'functional');
  write(root, 'README.md', 'feature, second candidate\n');
  git(root, 'add', '--', 'README.md');
  ok(root, 'wave', 'validate', 'a', '--rerun');
  const candidate = git(root, 'write-tree');
  const command = (file) => `riff wave review a --type functional --status pass --summary 'Fixture' --evidence ${file}`;
  refusedWith(root, OTHER_CANDIDATE, earlier.record);
  const retargeted = JSON.parse(readFileSync(path.join(root, earlier.artifact)));
  write(root, earlier.artifact, { ...retargeted, candidate });
  refusedWith(root, NOT_RECORDED, earlier.record);
  refusedWith(root, NOT_RECORDED, command(handWritten(root, 'functional', candidate)));
  editedThenRestored(root, review(root, '--type', 'functional'));
  assert.equal(read(root, '.riff-data/receipts/a-functional.json').candidate, candidate);
});

test('discovery review accepts only an artifact riff review run wrote for this dossier, unchanged', () => {
  const root = fixture();
  enroll(root);
  const earlier = review(root, '--type', 'discovery');
  write(root, 'PROJECT.md', 'Fixture contract, revised\n');
  const { digest } = JSON.parse(ok(root, 'discovery', 'snapshot'));
  refusedWith(root, OTHER_CANDIDATE, earlier.record);
  refusedWith(root, NOT_RECORDED, `riff discovery review --evidence ${handWritten(root, 'discovery', digest)}`);
  editedThenRestored(root, review(root, '--type', 'discovery'));
  ok(root, 'discovery', 'check');
});

test('finish --review accepts only an artifact riff review run wrote for this HEAD, unchanged', () => {
  const root = fixture();
  enroll(root);
  assert.equal(record(root, review(root, '--type', 'discovery').record).status, 0);
  git(root, 'add', '--', 'docs/specs/readiness.json');
  commit(root, 'Dossier');
  validatedCandidate(root);
  assert.equal(record(root, review(root, '--type', 'functional').record).status, 0);
  commit(root);
  write(root, '.riff-data/a-improvements.json', []);
  ok(root, 'improve', 'record', '--phase', 'a', '--file', '.riff-data/a-improvements.json');
  ok(root, 'wave', 'complete', 'a', '--commit', 'HEAD');
  const earlier = review(root, '--type', 'delivery');
  write(root, 'notes.txt', 'after the first delivery review\n');
  git(root, 'add', '--', 'notes.txt');
  commit(root, 'Later change');
  refusedWith(root, OTHER_CANDIDATE, earlier.record);
  refusedWith(root, NOT_RECORDED, `riff finish --review ${handWritten(root, 'delivery', git(root, 'rev-parse', 'HEAD^{tree}'))}`);
  editedThenRestored(root, review(root, '--type', 'delivery'));
  ok(root, 'finish', '--check');
});

test('a new native fallback is refused with the declared route to use, and a receipt recorded before stays valid at every gate', () => {
  const root = fixture();
  validatedCandidate(root);
  const candidate = git(root, 'write-tree');
  const artifact = { version: 1, candidate, type: 'functional', status: 'pass', reviewedBy: 'native-subagent', fallbackReason: 'no reviewer CLI', reviewer: { id: 'fresh-subagent', independent: true }, evidence: ['README.md:1 read'], findings: [] };
  write(root, '.riff-data/native.json', artifact);
  rejected(root, /"via": "command" under reviewers\.roles\.functional.*Declared reviewers/, 'wave', 'review', 'a', '--type', 'functional', '--status', 'pass', '--summary', 'Native', '--evidence', '.riff-data/native.json');
  // What `wave review` wrote for such a fallback before hashes were recorded: a stored copy and a receipt.
  const bytes = JSON.stringify(artifact, null, 2);
  const stored = `.riff-data/evidence/a-functional-${sha(bytes)}.json`;
  write(root, stored, bytes);
  const receipt = { version: 1, phase: 'a', type: 'functional', status: 'pass', severity: null, candidate, evidence: { path: stored, hash: sha(bytes) }, reviewer: artifact.reviewer, summary: 'Recorded before', reviewedAt: new Date().toISOString(), model: null, reasoning: null };
  write(root, '.riff-data/receipts/a-functional.json', receipt);
  const state = read(root, '.riff-data/state.json');
  write(root, '.riff-data/state.json', { ...state, reviews: { ...state.reviews, functional: receipt } });
  assert.equal(JSON.parse(ok(root, 'status', '--json')).reviews.functional.valid, true);
  commit(root);
  write(root, '.riff-data/a-improvements.json', []);
  ok(root, 'improve', 'record', '--phase', 'a', '--file', '.riff-data/a-improvements.json');
  assert.match(ok(root, 'wave', 'complete', 'a', '--commit', 'HEAD'), /a completed/);
  assert.equal(JSON.parse(ok(root, 'status', '--json')).reviews.functional.valid, true);
  assert.match(ok(root, 'finish', '--check'), /Ready for explicit Git finalization/);
});

test('status and resume apply the planning-document rule of the one validity function', () => {
  const root = fixture();
  validatedCandidate(root);
  assert.equal(record(root, review(root, '--type', 'functional').record).status, 0);
  write(root, '.riff-data/a-improvements.json', []);
  ok(root, 'improve', 'record', '--phase', 'a', '--file', '.riff-data/a-improvements.json');
  write(root, 'PROJECT.md', 'Fixture contract, clarified after the review\n');
  git(root, 'add', '--', 'PROJECT.md');
  commit(root, 'Feature and a planning note');
  assert.equal(JSON.parse(ok(root, 'status', '--json')).reviews.functional.valid, true);
  assert.match(ok(root, 'wave', 'resume'), /a completed with the evidence of .*only planning documents changed: PROJECT\.md/);
  assert.equal(JSON.parse(ok(root, 'status', '--json')).reviews.functional.valid, true);
});

test('the lock is complete whenever it exists, a damaged lock is named, and a crashed holder is taken over', async () => {
  const root = fixture();
  const lock = path.join(root, '.riff-data', 'write.lock');
  const done = path.join(root, '.fixture-home', 'locker-done');
  const locker = spawn(process.execPath, ['--input-type=module', '-e', `
    import { writeFileSync } from 'node:fs';
    import { withLock } from ${JSON.stringify(LOCK_MODULE)};
    for (let index = 0; index < 3000; index++) withLock(${JSON.stringify(root)}, () => {});
    writeFileSync(${JSON.stringify(done)}, '');`], { stdio: 'ignore' });
  let reads = 0;
  const partial = [];
  while (!existsSync(done)) {
    let text;
    try { text = readFileSync(lock, 'utf8'); } catch { continue; }
    reads += 1;
    try { if (!Number.isInteger(JSON.parse(text).pid)) partial.push(text); } catch { partial.push(text); }
  }
  await new Promise((resolve) => (locker.exitCode === null ? locker.once('exit', resolve) : resolve()));
  assert.ok(reads > 0, 'the reader saw the lock at least once');
  assert.deepEqual(partial, []);
  for (const damaged of ['', '{"pid":', '{"pid":"me"}']) {
    writeFileSync(lock, damaged);
    rejected(root, /invalid RIFF lock/, 'wave', 'sync');
  }
  const gone = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout;
  writeFileSync(lock, JSON.stringify({ pid: Number(gone), at: new Date().toISOString() }));
  ok(root, 'wave', 'sync');
  assert.equal(existsSync(lock), false);
});

test('while another process holds the lock past its limit, the post-edit hook still scans and blocks a planted credential', () => {
  const root = fixture();
  const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' });
  try {
    const lock = path.join(root, '.riff-data', 'write.lock');
    writeFileSync(lock, JSON.stringify({ pid: holder.pid, at: new Date().toISOString() }));
    const stateBefore = readFileSync(path.join(root, '.riff-data', 'state.json'), 'utf8');
    // Built at run time so this file holds no credential pattern itself.
    const planted = ['AK', 'IA', 'FAKE'.repeat(4)].join('');
    const hook = (file, text) => {
      write(root, file, text);
      const started = Date.now();
      const result = spawnSync(process.execPath, [CLI, 'hook', 'post-tool'], { cwd: root, encoding: 'utf8', input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: path.join(root, file) } }) });
      assert.equal(result.status, 0, result.stderr);
      // Hosts stop this hook after 10 seconds.
      assert.ok(Date.now() - started < 10_000, `the hook took ${Date.now() - started} ms`);
      return JSON.parse(result.stdout);
    };
    const blocked = hook('src/settings.js', `export const key = '${planted}';\n`);
    assert.equal(blocked.decision, 'block');
    assert.match(blocked.reason, /likely production secret is present in settings\.js/);
    assert.deepEqual(hook('src/plain.txt', 'nothing to see\n'), {});
    assert.equal(JSON.parse(readFileSync(lock, 'utf8')).pid, holder.pid);
    assert.equal(readFileSync(path.join(root, '.riff-data', 'state.json'), 'utf8'), stateBefore);
    assert.match(readFileSync(path.join(root, '.riff-data', 'events.ndjson'), 'utf8'), /"type":"hook_post_tool".*"lockBusy":true/);
  } finally { holder.kill(); }
});
