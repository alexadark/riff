import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { proofFile } from './helpers/cli.mjs';

const CLI = fileURLToPath(new URL('../riff/bin/riff.mjs', import.meta.url));
const roots = [];
const areas = ['product', 'stories', 'journeys', 'wireframes', 'design', 'data', 'architecture', 'verification', 'risks', 'roadmap', 'decisions', 'diagrams'];
const read = (root, file) => JSON.parse(readFileSync(path.join(root, file), 'utf8'));
function write(root, file, value) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), typeof value === 'string' ? value : JSON.stringify(value));
}
const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
function cli(root, ...args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd: root, encoding: 'utf8',
    env: { ...process.env, HOME: path.join(root, '.fixture-home'), CODEX_HOME: path.join(root, '.fixture-home/.codex'), RIFF_IDEAS_FILE: path.join(root, '.fixture-home/ideas.ndjson') } });
  return { status: result.status, text: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}
function ok(root, ...args) {
  const result = cli(root, ...args);
  assert.equal(result.status, 0, result.text);
  return result.text;
}
function rejected(root, pattern, ...args) {
  const result = cli(root, ...args);
  assert.notEqual(result.status, 0, result.text);
  assert.match(result.text, pattern);
}
function commit(root, message = 'Fixture change') {
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message);
}
const proof = (root, type, candidate, status = 'pass') => proofFile(root, type, candidate, status);
function enroll(root) {
  write(root, 'docs/specs/readiness.json', { version: 1,
    areas: Object.fromEntries(areas.map((area) => [area, { files: ['PROJECT.md'] }])) });
  const snapshot = JSON.parse(ok(root, 'discovery', 'snapshot'));
  ok(root, 'discovery', 'review', '--evidence', proof(root, 'discovery', snapshot.digest));
  ok(root, 'discovery', 'check');
  return snapshot;
}
function fixture({ enrolled = true, phases = ['a'], unborn = false } = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'riff-delivery-cli-')));
  roots.push(root);
  git(root, 'init', '-q');
  write(root, '.gitignore', '.fixture-home/\n.riff-codex\n.agents/\n.codex/\n');
  write(root, 'README.md', 'baseline\n');
  write(root, 'PROJECT.md', 'Fixture contract\n');
  write(root, 'taste.md', 'Fixture conventions\n');
  write(root, 'ROADMAP.yaml', { version: 1, project: { name: 'Fixture' }, phases: phases.map((id, index) => ({
    id, title: `Fixture ${id}`, outcome: 'Visible fixture outcome', priority: 'P2', depends_on: index ? [phases[index - 1]] : [],
  })) });
  git(root, 'add', '--', '.gitignore', 'README.md', 'PROJECT.md', 'taste.md', 'ROADMAP.yaml');
  if (!unborn) commit(root, 'Baseline');
  ok(root, 'init', '--project-root', root, '--non-interactive');
  ok(root, 'wave', 'sync');
  if (enrolled) {
    enroll(root);
    git(root, 'add', '--', 'docs/specs/readiness.json');
    if (!unborn) commit(root, 'Dossier');
  }
  return root;
}
function validate(root, id = 'a') {
  return ok(root, 'wave', 'validate', id, '--run', '--command', JSON.stringify([process.execPath, '-e',
    'require("node:assert/strict").match(require("node:fs").readFileSync("README.md", "utf8"), /feature/)']), '--paths', '["README.md"]');
}
function candidate(root) {
  write(root, 'README.md', 'feature\n');
  git(root, 'add', '--', 'README.md');
  validate(root);
  const tree = git(root, 'write-tree');
  ok(root, 'wave', 'review', 'a', '--type', 'functional', '--status', 'pass', '--summary', 'Fixture behavior verified', '--evidence', proof(root, 'functional', tree));
  return tree;
}
function improvementPass(root, id = 'a') {
  write(root, `.riff-codex-state/${id}-improvements.json`, []);
  ok(root, 'improve', 'record', '--phase', id, '--file', `.riff-codex-state/${id}-improvements.json`);
}
function checkpoint(root) {
  ok(root, 'wave', 'checkpoint', 'a', '--summary', 'Fixture feature verified', '--next', 'Consult ROADMAP.yaml and verify delivery');
}
function injectFinding(root, severity = 'LOW') {
  // Deliberately seed test state, never a real consumer's state.
  const state = read(root, '.riff-codex-state/state.json');
  state.securityFindings.push({ kind: 'fixture-warning', severity, summary: 'Synthetic lifecycle warning', phase: 'a', reviewedAt: new Date().toISOString() });
  write(root, '.riff-codex-state/state.json', state);
  return JSON.parse(ok(root, 'observations', 'list')).find((item) => item.kind === 'fixture-warning');
}
test.after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

test('discovery enrollment gates activation, preserves review on snapshot, and invalidates changed or removed contracts', () => {
  const unborn = fixture({ unborn: true });
  ok(unborn, 'wave', 'activate', 'a');
  checkpoint(unborn);
  assert.equal(JSON.parse(ok(unborn, 'wave', 'context', 'a')).checkpoint.head, null);
  const legacy = fixture({ enrolled: false });
  ok(legacy, 'wave', 'activate', 'a');
  const root = fixture();
  const review = read(root, '.riff-codex-state/state.json').discovery.review;
  ok(root, 'discovery', 'snapshot');
  assert.deepEqual(read(root, '.riff-codex-state/state.json').discovery.review, review);
  ok(root, 'discovery', 'check');
  write(root, 'taste.md', 'Revised conventions\n');
  rejected(root, /stale/, 'wave', 'activate', 'a');
  const snapshot = JSON.parse(ok(root, 'discovery', 'snapshot'));
  rejected(root, /review/, 'discovery', 'check');
  ok(root, 'discovery', 'review', '--evidence', proof(root, 'discovery', snapshot.digest));
  ok(root, 'wave', 'activate', 'a');
  ok(root, 'wave', 'block', 'a', '--kind', 'credentials-or-access', '--reason', 'Synthetic missing fixture access');
  rmSync(path.join(root, 'docs/specs/readiness.json'));
  rejected(root, /discovery|missing/, 'wave', 'resume', 'a', '--reason', 'Access recovered');
});

test('enrolled completion needs explicit handling of blocking observations; final verification accounts for new warnings', () => {
  const root = fixture();
  ok(root, 'wave', 'activate', 'a');
  const tree = candidate(root);
  commit(root);
  checkpoint(root);
  const context = JSON.parse(ok(root, 'wave', 'context', 'a'));
  assert.equal(context.checkpoint.candidate, tree);
  assert.equal(context.checkpointStale, false);
  const warning = injectFinding(root, 'HIGH');
  rejected(root, /HIGH.*blocks/, 'wave', 'complete', 'a', '--commit', 'HEAD');
  ok(root, 'observations', 'review', '--id', warning.id, '--revision', warning.revision, '--status', 'false_positive', '--note', 'Synthetic fixture injection, not a real code defect.');
  improvementPass(root);
  ok(root, 'wave', 'complete', 'a', '--commit', 'HEAD');
  rejected(root, /delivery review/, 'finish', '--check');
  write(root, '.riff-codex-state/write.lock', { pid: process.pid });
  rejected(root, /busy/, 'finish', '--review', proof(root, 'delivery', tree));
  rmSync(path.join(root, '.riff-codex-state/write.lock'));
  ok(root, 'finish', '--review', proof(root, 'delivery', tree));
  ok(root, 'finish', '--check');
  const later = injectFinding(root);
  rejected(root, /observation/, 'finish', '--check');
  ok(root, 'observations', 'review', '--id', later.id, '--revision', later.revision, '--status', 'false_positive', '--note', 'Synthetic final verification fixture, no production defect.');
  ok(root, 'finish', '--check');
  write(root, 'README.md', 'feature corrected\n');
  git(root, 'add', '--', 'README.md');
  commit(root);
  rejected(root, /delivery review/, 'finish', '--check');
});

test('nonblocking observations stay listed without blocking completion, and checkpoints become stale on edits', () => {
  const root = fixture({ phases: ['a', 'phase.follow-up'] });
  ok(root, 'wave', 'activate', 'a');
  candidate(root);
  checkpoint(root);
  assert.equal(JSON.parse(ok(root, 'wave', 'context', 'a')).checkpointStale, false, 'staging alone must not stale the checkpoint');
  write(root, 'README.md', 'feature changed\n');
  assert.equal(JSON.parse(ok(root, 'wave', 'context', 'a')).checkpointStale, true);
  git(root, 'add', '--', 'README.md');
  validate(root);
  const tree = git(root, 'write-tree');
  ok(root, 'wave', 'review', 'a', '--type', 'functional', '--status', 'pass', '--summary', 'Updated fixture', '--evidence', proof(root, 'functional', tree));
  commit(root);
  checkpoint(root);
  injectFinding(root);
  improvementPass(root);
  ok(root, 'wave', 'complete', 'a', '--commit', 'HEAD');
});

test('failed unchanged attempts cannot turn into success through repeated review or recovery', () => {
  const root = fixture();
  const digest = JSON.parse(ok(root, 'discovery', 'snapshot')).digest;
  ok(root, 'discovery', 'review', '--evidence', proof(root, 'discovery', digest, 'fail'));
  rejected(root, /review/, 'discovery', 'check');
  ok(root, 'discovery', 'snapshot');
  rejected(root, /unchanged|failure/, 'discovery', 'review', '--evidence', proof(root, 'discovery', digest));
  write(root, 'PROJECT.md', 'Corrected fixture contract\n');
  enroll(root);
  git(root, 'add', '--', 'PROJECT.md');
  commit(root);
  ok(root, 'wave', 'activate', 'a');
  write(root, 'README.md', 'feature\n');
  git(root, 'add', '--', 'README.md');
  const failCommand = JSON.stringify([process.execPath, '-e', 'process.exit(1)']);
  rejected(root, /Validation fail/, 'wave', 'validate', 'a', '--run', '--command', failCommand, '--paths', '["README.md"]');
  rejected(root, /unchanged/, 'wave', 'validate', 'a', '--run', '--command', JSON.stringify([process.execPath, '-e', 'process.exit(0)']), '--paths', '["README.md"]');
  rejected(root, /unchanged/, 'wave', 'validate', 'a', '--status', 'pass', '--command', 'declaration', '--summary', 'Attempted reset');
  write(root, 'README.md', 'feature fixed without retry\n');
  git(root, 'add', '--', 'README.md');
  rejected(root, /requires wave retry/, 'wave', 'validate', 'a', '--run', '--command', failCommand, '--paths', '["README.md"]');
  // Another phase of a batch validated since: the correction is still recorded against this phase's own failure.
  const stateFile = path.join(root, '.riff-codex-state/state.json');
  writeFileSync(stateFile, JSON.stringify({ ...read(root, '.riff-codex-state/state.json'), lastValidation: { phase: 'other', status: 'pass' } }));
  ok(root, 'wave', 'retry', 'a', '--reason', 'Correct fixture cause');
  checkpoint(root);
  ok(root, 'wave', 'resume');
  assert.equal(read(root, '.riff-codex-state/state.json').phases[0].attempts, 1);
  write(root, 'README.md', 'feature\n');
  git(root, 'add', '--', 'README.md');
  rejected(root, /unchanged|correction/, 'wave', 'validate', 'a', '--run', '--command', failCommand, '--paths', '["README.md"]');
  write(root, 'README.md', 'feature corrected\n');
  git(root, 'add', '--', 'README.md');
  validate(root);
  const tree = git(root, 'write-tree');
  ok(root, 'wave', 'review', 'a', '--type', 'functional', '--status', 'fail', '--summary', 'Synthetic review failure', '--evidence', proof(root, 'functional', tree, 'fail'));
  rejected(root, /unchanged|failure/, 'wave', 'review', 'a', '--type', 'functional', '--status', 'pass', '--summary', 'Unchanged review attempt', '--evidence', proof(root, 'functional', tree));
});

test('status --json and wave context --json expose stable host contracts without changing the text output', () => {
  const root = fixture({ phases: ['a', 'b'] });
  const text = ok(root, 'status');
  assert.match(text, /^Fixture: no objective yet\n0\/2 phases completed\. Active: none\. Next: a\.\nHuman action: none\n$/);

  const idle = JSON.parse(ok(root, 'status', '--json'));
  assert.equal(idle.schema, 'riff.status/1');
  assert.deepEqual(idle.project, { name: 'Fixture', objective: null });
  assert.deepEqual(idle.progress, { completed: 0, total: 2 });
  assert.equal(idle.active, null);
  assert.deepEqual(idle.next, { id: 'a', title: 'Fixture a' });
  assert.equal(idle.humanAction, null);
  assert.deepEqual(idle.phases, [{ id: 'a', title: 'Fixture a', status: 'ready' }, { id: 'b', title: 'Fixture b', status: 'ready' }]);
  assert.deepEqual(idle.findings, []);
  assert.deepEqual(idle.reviews, { functional: null, security: null });

  ok(root, 'wave', 'activate', 'a');
  assert.equal(JSON.parse(ok(root, 'status', '--json')).active, 'a');
  const finding = injectFinding(root, 'HIGH');
  assert.deepEqual(JSON.parse(ok(root, 'status', '--json')).findings,
    [{ id: finding.id, severity: 'HIGH', summary: 'Synthetic lifecycle warning', phase: 'a' }]);

  const context = JSON.parse(ok(root, 'wave', 'context', '--json'));
  assert.equal(context.schema, 'riff.wave-context/1');
  assert.equal(context.phase.id, 'a');
  assert.equal(JSON.parse(ok(root, 'wave', 'context', 'b', '--json')).phase.id, 'b');
  assert.deepEqual(JSON.parse(ok(root, 'wave', 'context', 'b')), JSON.parse(ok(root, 'wave', 'context', 'b', '--json')));
});

test('wave validate --run stops after 60 s by default, configurable per run or per project', () => {
  const root = fixture({ enrolled: false });
  ok(root, 'wave', 'activate', 'a');
  write(root, 'README.md', 'feature\n');
  git(root, 'add', '--', 'README.md');
  const slow = JSON.stringify([process.execPath, '-e', 'setTimeout(() => {}, 5000)']);
  rejected(root, /exceeded 1 s and was stopped/, 'wave', 'validate', 'a', '--run', '--command', slow, '--paths', '["README.md"]', '--timeout-seconds', '1');
  rejected(root, /--timeout-seconds must be a positive number/, 'wave', 'validate', 'a', '--run', '--command', slow, '--paths', '["README.md"]', '--timeout-seconds', '0');
  const config = read(root, '.riff-data/config.json');
  write(root, '.riff-data/config.json', { ...config, validation: { runTimeoutSeconds: 1 } });
  rejected(root, /exceeded 1 s/, 'wave', 'validate', 'a', '--run', '--command', slow, '--paths', '["README.md"]');
  validate(root);
});

test('delivery policy defaults to standing merge and asked deployment, follows finish.push and is set per project', () => {
  const root = fixture({ enrolled: false });
  const initial = JSON.parse(ok(root, 'delivery'));
  assert.deepEqual([initial.merge.value, initial.deploy.value, initial.push.value], ['standing', 'ask', true]);
  assert.equal(initial.merge.source, 'RIFF default');
  git(root, 'config', '--local', 'finish.push', 'false');
  const configured = JSON.parse(ok(root, 'delivery', '--merge', 'ask', '--deploy', 'none'));
  assert.deepEqual([configured.merge.value, configured.deploy.value, configured.push.value], ['ask', 'none', false]);
  assert.deepEqual(read(root, '.riff-data/config.json').delivery, { merge: 'ask', deploy: 'none' });
  rejected(root, /--merge must be standing, ask or none/, 'delivery', '--merge', 'always');
  const hook = spawnSync(process.execPath, [CLI, 'hook', 'session-start'], { cwd: root, input: '{}', encoding: 'utf8', env: { ...process.env, HOME: path.join(root, '.fixture-home') } });
  assert.match(hook.stdout, /Delivery policy \(riff delivery\): merge=ask, deploy=none, push=off/);
});

test('delivery without RIFF state reports defaults but refuses to write', () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'riff-delivery-bare-')));
  roots.push(root);
  git(root, 'init', '-q');
  assert.equal(JSON.parse(ok(root, 'delivery')).merge.value, 'standing');
  rejected(root, /no RIFF configuration/, 'delivery', '--merge', 'ask');
});

test('init --check changes nothing and reports worktrees, chained hooks and what init touches', () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'riff-init-check-')));
  roots.push(root);
  git(root, 'init', '-q');
  write(root, 'README.md', 'baseline\n');
  git(root, 'add', 'README.md');
  commit(root, 'Baseline');
  write(root, '.git/hooks/pre-commit', '#!/bin/sh\nexit 0\n');
  const worktree = `${root}-wt`;
  roots.push(worktree);
  git(root, 'worktree', 'add', '-q', worktree);
  write(worktree, 'draft.txt', 'in progress\n');
  const report = ok(root, 'init', '--check');
  assert.match(report, /nothing was changed/);
  assert.match(report, /No blocking problem/);
  assert.match(report, /has 1 uncommitted change/);
  assert.match(report, /existing pre-commit hook will be kept and chained/);
  assert.match(report, /\.git\/info\/exclude/);
  const json = JSON.parse(ok(root, 'init', '--check', '--json'));
  assert.equal(json.ok, true);
  assert.equal(git(root, 'status', '--porcelain'), '');
  assert.equal(readFileSync(path.join(root, '.git/hooks/pre-commit'), 'utf8'), '#!/bin/sh\nexit 0\n');
  for (const name of ['.riff-data', '.riff-cli', '.claude', '.codex']) assert.throws(() => readFileSync(path.join(root, name, 'x')));
  write(root, '.githooks/pre-commit', '#!/bin/sh\n');
  git(root, 'add', '.githooks/pre-commit');
  commit(root, 'Tracked hooks');
  git(root, 'config', 'core.hooksPath', '.githooks');
  rejected(root, /tracked by Git/, 'init', '--check');
});
