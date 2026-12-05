import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { planningDocuments } from '../riff/lib/gates.mjs';
import { CLI, baseEnv, cleanup, cli, commit, fixture, git, ok, read, record, review, validatedCandidate, write } from './helpers/reviewers.mjs';

test.after(cleanup);

// A declared stand-in reviewer: logs each prompt, then answers every numbered done_when line.
// It fails with a blocking finding while `.fixture-home/mode` says `fail`.
const STUB = `const fs = require('node:fs');
const [log, modeFile] = process.argv.slice(2);
const prompt = fs.readFileSync(0, 'utf8');
fs.appendFileSync(log, JSON.stringify(prompt) + '\\n');
const mode = fs.existsSync(modeFile) ? fs.readFileSync(modeFile, 'utf8').trim() : 'pass';
const block = (prompt.split('\\ndone_when:\\n')[1] ?? '').split('\\nverify:')[0];
const criteria = block.split('\\n').map((row) => row.match(/^(\\d+)\\. (.*)$/)).filter(Boolean)
  .map((match) => ({ index: Number(match[1]), text: match[2], verdict: mode === 'fail' ? 'unmet' : 'met', file: 'README.md', line: 1, note: 'Stand-in check.' }));
const findings = mode === 'fail' ? [{ severity: 'HIGH', title: 'Broken feature', location: 'README.md:1', evidence: 'Stand-in.', recommendation: 'Fix it.' }] : [];
console.log(JSON.stringify({ status: mode, summary: 'Stand-in reviewer read the change.', evidence: ['README.md:1'], findings, criteria }));
`;

function standIn(root, extra = {}) {
  write(root, '.fixture-home/stub.cjs', STUB);
  const entry = { via: 'command', argv: [process.execPath, path.join(root, '.fixture-home/stub.cjs'), path.join(root, '.fixture-home/stub.log'), path.join(root, '.fixture-home/mode')], family: 'stand-in', model: 'stub' };
  write(root, '.riff-data/config.json', { ...read(root, '.riff-data/config.json'), reviewers: { roles: { functional: [entry] }, ...extra } });
}

const prompts = (root) => readFileSync(path.join(root, '.fixture-home/stub.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const lastPrompt = (root) => prompts(root).at(-1);
const tree = (root) => git(root, 'write-tree');
const mode = (root, value) => write(root, '.fixture-home/mode', value);

function stageAndValidate(root, files, phases = ['a']) {
  for (const [file, text] of Object.entries(files)) write(root, file, text);
  git(root, 'add', '--', ...Object.keys(files));
  for (const id of phases) ok(root, 'wave', 'validate', id, '--run', '--command', JSON.stringify([process.execPath, '-e', '0']), '--paths', JSON.stringify(Object.keys(files)));
}

function recorded(root, result) {
  const outcome = record(root, result.record);
  assert.equal(outcome.status, 0, outcome.text);
}

test('after a passing review a small change gets a delta review that records both trees; above the default limit the whole candidate is reviewed', () => {
  const root = fixture();
  standIn(root);
  validatedCandidate(root);
  const first = review(root, '--type', 'functional');
  assert.equal(first.status, 'pass');
  assert.equal(read(root, first.artifact).delta, undefined);
  assert.doesNotMatch(lastPrompt(root), /delta review/i);
  recorded(root, first);
  const base = tree(root);

  stageAndValidate(root, { 'README.md': 'feature\nfixed\n' });
  const second = review(root, '--type', 'functional');
  const text = lastPrompt(root);
  assert.match(text, /This is a delta review/);
  assert.match(text, /1\. README contains feature/);
  assert.match(text, /\+fixed/);
  assert.doesNotMatch(text, /Staged candidate against the phase start/);
  assert.deepEqual(read(root, second.artifact).delta, { base_tree: base, tree: tree(root), changed_lines: 1 });
  recorded(root, second);

  // 401 changed lines: one more than the default `reviewers.deltaMaxLines`.
  stageAndValidate(root, { 'README.md': `feature\nfixed\n${Array.from({ length: 401 }, (_, index) => `line ${index}`).join('\n')}\n` });
  const third = review(root, '--type', 'functional');
  assert.equal(read(root, third.artifact).delta, undefined);
  assert.doesNotMatch(lastPrompt(root), /delta review/i);
  assert.match(lastPrompt(root), /Staged candidate against the phase start/);
});

test('a failed round keeps the recheck rules and its count; the next review is a full re-review', () => {
  const root = fixture();
  standIn(root, { deltaMaxLines: 50 });
  validatedCandidate(root);
  recorded(root, review(root, '--type', 'functional'));

  stageAndValidate(root, { 'README.md': 'feature\nbroken\n' });
  mode(root, 'fail');
  const failed = review(root, '--type', 'functional');
  assert.equal(failed.status, 'fail');
  assert.equal(failed.failedRounds, 1);
  recorded(root, failed);

  stageAndValidate(root, { 'README.md': 'feature\nrepaired\n' });
  mode(root, 'pass');
  const after = review(root, '--type', 'functional');
  assert.equal(after.status, 'pass');
  assert.equal(after.failedRounds, 1);
  assert.equal(read(root, after.artifact).delta, undefined);
  assert.match(lastPrompt(root), /Re-review: this is functional review round 2/);
  assert.doesNotMatch(lastPrompt(root), /This is a delta review/);
  assert.equal(read(root, '.riff-data/state.json').phases[0].reviewRounds.functional.failed, 1);
});

test('a delta review of batch members keeps each diff to the phase owned paths', () => {
  const root = fixture();
  standIn(root);
  write(root, 'ROADMAP.yaml', { version: 1, project: { name: 'Fixture' }, phases: ['a', 'b'].map((id) => ({ id, title: `Fixture ${id}`, outcome: `${id} works`, priority: 'P2', depends_on: [], owns: [`src/${id}`], done_when: [`${id} feature exists`] })) });
  git(root, 'add', '--', 'ROADMAP.yaml');
  commit(root, 'Batch roadmap');
  ok(root, 'wave', 'sync');
  ok(root, 'wave', 'activate', 'a');
  ok(root, 'wave', 'activate', 'b');
  stageAndValidate(root, { 'src/a/feature.txt': 'a\n', 'src/b/feature.txt': 'b\n' }, ['a', 'b']);
  for (const result of review(root, '--type', 'functional', '--phase', 'a,b').reviews) recorded(root, result);
  const base = tree(root);

  stageAndValidate(root, { 'src/a/feature.txt': 'a\na2\n', 'src/b/feature.txt': 'b\nb2\nb3\n' }, ['a', 'b']);
  const results = review(root, '--type', 'functional', '--phase', 'a,b').reviews;
  assert.deepEqual(results.map((result) => [result.phase, read(root, result.artifact).delta]), [
    ['a', { base_tree: base, tree: tree(root), changed_lines: 1 }],
    ['b', { base_tree: base, tree: tree(root), changed_lines: 2 }],
  ]);
  const promptA = prompts(root).find((prompt) => prompt.includes('This is a delta review') && prompt.includes('Phase a:'));
  assert.match(promptA, /\+a2/);
  assert.doesNotMatch(promptA, /\+b2/);
});

test('a commit that differs from the reviewed tree only in planning documents keeps its receipts; any other file needs a new validation', () => {
  const cases = [
    { file: 'ROADMAP.yaml', accepted: true },
    { file: 'PROJECT.md', accepted: true },
    { file: 'docs/notes.md', accepted: false },
    { file: 'taste.md', accepted: false },
  ];
  for (const { file, accepted } of cases) {
    const root = fixture();
    validatedCandidate(root);
    recorded(root, review(root, '--type', 'functional'));
    write(root, file, file === 'ROADMAP.yaml' ? `${readFileSync(path.join(root, file), 'utf8')}\n# Planning note\n` : 'Changed after review\n');
    git(root, 'add', '--', file);
    const hook = spawnSync(process.execPath, [CLI, 'hook', 'git-pre-commit'], { cwd: root, encoding: 'utf8', env: { ...process.env, ...baseEnv(root) } });
    assert.equal(hook.status, accepted ? 0 : 1, `${file}: ${hook.stderr}`);
    if (!accepted) assert.match(hook.stderr, /validation for this exact candidate is required/, file);
    write(root, '.riff-data/a-improvements.json', '[]');
    ok(root, 'improve', 'record', '--phase', 'a', '--file', '.riff-data/a-improvements.json');
    execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Feature', '--no-verify'], { cwd: root });
    const completion = cli(root, {}, 'wave', 'complete', 'a', '--commit', 'HEAD');
    assert.equal(completion.status, accepted ? 0 : 1, `${file}: ${completion.text}`);
    const phase = read(root, '.riff-data/state.json').phases[0];
    if (accepted) {
      assert.equal(phase.status, 'completed');
      assert.deepEqual(phase.planningDifference.files, [file], file);
      assert.equal(phase.planningDifference.commit_tree, git(root, 'rev-parse', 'HEAD^{tree}'));
    } else assert.match(completion.text, /validation for this exact candidate is required/, file);
  }
});

test('planning documents come from the recorded dossier snapshot, or the two named files without a manifest', () => {
  const root = fixture();
  assert.deepEqual(planningDocuments(root, { discovery: null }), ['PROJECT.md', 'ROADMAP.yaml']);
  write(root, 'docs/specs/readiness.json', '{}');
  const files = ['PROJECT.md', 'ROADMAP.yaml', 'taste.md', 'docs/specs/stories.md', 'docs/specs/readiness.json'];
  assert.deepEqual(planningDocuments(root, { discovery: { files } }), files);
  // An enrolled project without a recorded snapshot has no planning document yet.
  assert.deepEqual(planningDocuments(root, { discovery: null }), []);
});
