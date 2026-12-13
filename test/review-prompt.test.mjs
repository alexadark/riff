import assert from 'node:assert/strict';
import { chmodSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { expectCriteria, parseVerdict, SCHEMA_FILE } from '../riff/lib/review/output.mjs';
import { noteWrittenArtifact } from '../riff/lib/review/artifact.mjs';
import { buildPrompt } from '../riff/lib/review/prompt.mjs';
import { calls, cleanup, cli, commit, enroll, fixture, git, ok, plan, read, record, review, validatedCandidate, write } from './helpers/reviewers.mjs';

test.after(cleanup);

test('a finding deferred to a security expert lets phases and delivery continue, is passed to later reviewers and is listed at the end', () => {
  const root = fixture();
  enroll(root);
  assert.equal(record(root, review(root, '--type', 'discovery').record).status, 0);
  git(root, 'add', '--', 'docs/specs/readiness.json');
  commit(root, 'Dossier');
  plan(root, { 'agy:gemini-4-neon-high': 'pass-with-high' });
  validatedCandidate(root);
  const failed = review(root, '--type', 'security');
  assert.equal(record(root, failed.record.replace(/'<[^']*>'/g, "'Needs a threat model'")).status, 0);
  const finding = JSON.parse(ok(root, 'observations', 'list')).find((item) => item.status === 'pending' && item.severity === 'HIGH');
  ok(root, 'observations', 'review', '--id', finding.id, '--revision', finding.revision, '--status', 'expert_review', '--note', 'Interim: deny cross-user access by default; expert to confirm the threat model');
  plan(root, {});
  write(root, 'README.md', 'feature reworked\n');
  git(root, 'add', '--', 'README.md');
  ok(root, 'wave', 'validate', 'a', '--run', '--command', JSON.stringify([process.execPath, '-e', 'process.exit(0)']), '--paths', '["README.md"]');
  assert.equal(record(root, review(root, '--type', 'security').record).status, 0);
  // The round after a failure only rechecks the earlier findings.
  assert.match(calls(root).at(-1), / deferred recheck$/);
  assert.equal(record(root, review(root, '--type', 'functional').record).status, 0);
  assert.doesNotMatch(calls(root).at(-1), /recheck/);
  commit(root);
  ok(root, 'wave', 'checkpoint', 'a', '--summary', 'Feature verified', '--next', 'Verify delivery');
  write(root, '.riff-data/a-improvements.json', []);
  ok(root, 'improve', 'record', '--phase', 'a', '--file', '.riff-data/a-improvements.json');
  ok(root, 'wave', 'complete', 'a', '--commit', 'HEAD');
  assert.equal(record(root, review(root, '--type', 'delivery').record).status, 0);
  assert.match(ok(root, 'finish', '--check'), /Points for a human expert.*\n- HIGH .*Interim: deny cross-user access by default/);
});

const LINES = ['README contains feature', 'The CLI prints the count', 'Old artifacts stay valid'];
const base = { status: 'pass', summary: 'Checked.', evidence: ['Read README.md.'], findings: [] };
const line = (index, verdict, extra = {}) => ({ index, text: LINES[index - 1], verdict, file: verdict === 'unverifiable' ? null : 'README.md', line: verdict === 'unverifiable' ? null : 1, note: 'Seen.', ...extra });
const answer = (criteria) => JSON.stringify({ ...base, criteria });

test('a functional answer must give one located verdict per frozen done_when line, in order', () => {
  const cases = [
    { name: 'every line met', criteria: [line(1, 'met'), line(2, 'met'), line(3, 'met')], status: 'pass' },
    { name: 'an unmet line fails with no finding', criteria: [line(1, 'met'), line(2, 'unmet'), line(3, 'met')], status: 'fail' },
    { name: 'an unverifiable line does not fail', criteria: [line(1, 'met'), line(2, 'unverifiable'), line(3, 'met')], status: 'pass' },
    { name: 'a skipped line', criteria: [line(1, 'met'), line(2, 'met')], error: /one entry per done_when line/ },
    { name: 'no criteria at all', criteria: undefined, error: /one entry per done_when line/ },
    { name: 'lines out of order', criteria: [line(2, 'met', { index: 1 }), line(1, 'met', { index: 2 }), line(3, 'met')], error: /line 1 .*does not match/ },
    { name: 'met without a location', criteria: [line(1, 'met', { file: null }), line(2, 'met'), line(3, 'met')], error: /line 1 is met without a file and line/ },
    { name: 'unmet without a line number', criteria: [line(1, 'met'), line(2, 'unmet', { line: null }), line(3, 'met')], error: /line 2 is unmet without a file and line/ },
    { name: 'an unknown verdict', criteria: [line(1, 'partly'), line(2, 'met'), line(3, 'met')], error: /line 1 has no valid verdict/ },
  ];
  for (const item of cases) {
    const parsed = parseVerdict(answer(item.criteria), LINES);
    if (item.error) assert.match(String(parsed.error), item.error, item.name);
    else {
      assert.equal(parsed.verdict.status, item.status, item.name);
      assert.deepEqual(parsed.verdict.criteria.map((entry) => entry.text), LINES, item.name);
    }
  }
  // Text is compared loosely (case, spacing, quotes), so a faithful copy is not refused for a backtick.
  assert.equal(parseVerdict(answer([line(1, 'met', { text: '`README` contains  feature.' }), line(2, 'met'), line(3, 'met')]), LINES).verdict.criteria[0].text, LINES[0]);
});

test('security, delivery and dossier answers, and functional answers recorded before criteria, keep their accepted shape', () => {
  const finding = { severity: 'medium', title: 'No rate limit', location: 'api.js:4', evidence: 'Loop.', recommendation: 'Limit.' };
  const recorded = {
    security: { status: 'pass', summary: 'No exposure.', evidence: ['Read api.js.'], findings: [finding] },
    delivery: { status: 'pass', summary: 'Journeys work.', evidence: ['Traced sign-up.'], findings: [] },
    discovery: { status: 'fail', summary: 'Gap.', evidence: ['Read PROJECT.md.'], findings: [{ ...finding, severity: 'HIGH' }] },
    functional: { status: 'pass', summary: 'Outcome met.', evidence: ['Read README.md.'], findings: [] },
  };
  for (const [type, output] of Object.entries(recorded)) {
    for (const raw of [JSON.stringify(output), JSON.stringify({ ...output, criteria: null })]) {
      const { verdict, error } = parseVerdict(raw, null);
      assert.equal(error, undefined, type);
      assert.deepEqual(Object.keys(verdict), ['status', 'summary', 'evidence', 'findings'], type);
      assert.equal(verdict.status, output.status, type);
    }
  }
  // A phase with no done_when lines expects an empty list and accepts an answer without one.
  assert.equal(parseVerdict(JSON.stringify(recorded.functional), []).verdict.status, 'pass');
  // The registered expectation is what the review chain applies when it calls parseVerdict(raw).
  expectCriteria(LINES);
  assert.match(parseVerdict(JSON.stringify(recorded.functional)).error, /one entry per done_when line/);
  expectCriteria(null);
  assert.equal(parseVerdict(JSON.stringify(recorded.functional)).verdict.status, 'pass');
});

test('the output schema is strict for every runner and the prompts carry calibrated severities', () => {
  const schema = JSON.parse(readFileSync(SCHEMA_FILE, 'utf8'));
  const objects = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.properties) objects.push(node);
    for (const value of Object.values(node)) walk(value);
  };
  walk(schema);
  for (const object of objects) {
    assert.equal(object.additionalProperties, false);
    assert.deepEqual([...object.required].sort(), Object.keys(object.properties).sort());
  }
  assert.ok(schema.properties.criteria.anyOf.some((option) => option.type === 'null'), 'criteria is nullable for other review types');
  const prompts = path.join(path.dirname(SCHEMA_FILE));
  for (const file of ['shared.md', 'security.md']) {
    const text = readFileSync(path.join(prompts, file), 'utf8');
    for (const level of ['HIGH', 'MEDIUM', 'LOW']) {
      const examples = text.split('\n').filter((row) => row.startsWith(`- ${level} example:`)).length;
      assert.ok(examples >= 2 && examples <= 3, `${file} has ${examples} ${level} examples`);
    }
  }
  const functional = buildPrompt('functional', 'context');
  assert.match(functional, /`criteria`/);
  assert.match(functional, /location you actually read/);
});

// A stand-in reviewer that answers with fake-answer.json, whatever the prompt says.
const FIXED = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const via = path.basename(process.argv[1]).replace('fake-', '');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log(via + ' 0.0.0-fixed'); process.exit(0); }
if (args[0] === 'login') process.exit(0);
const dir = path.dirname(process.argv[1]);
const prompt = via === 'agy' ? (args.find((arg) => arg.startsWith('--print=')) ?? '').slice('--print='.length) : fs.readFileSync(0, 'utf8');
fs.appendFileSync(path.join(dir, 'fake-calls.log'), via + (prompt.includes('1. README contains feature') ? ' numbered' : ' plain') + '\\n');
const body = fs.readFileSync(path.join(dir, 'fake-answer.json'), 'utf8');
if (via === 'codex') fs.writeFileSync(args[args.indexOf('-o') + 1], body);
else if (via === 'opencode') console.log(JSON.stringify({ type: 'text', part: { type: 'text', text: body } }));
else if (via === 'agy') console.log(JSON.stringify({ status: 'SUCCESS', response: body }));
else console.log(JSON.stringify({ is_error: false, result: body, structured_output: JSON.parse(body) }));
`;

function threeLinePhase() {
  const root = fixture();
  for (const via of ['codex', 'opencode', 'agy']) { write(root, `.fixture-home/fake-${via}`, FIXED); chmodSync(path.join(root, `.fixture-home/fake-${via}`), 0o755); }
  write(root, 'ROADMAP.yaml', { version: 1, project: { name: 'Fixture' }, phases: [{ id: 'a', title: 'Fixture a', outcome: 'README announces the feature', priority: 'P2', depends_on: [], done_when: LINES }] });
  git(root, 'add', '--', 'ROADMAP.yaml');
  commit(root, 'Three acceptance lines');
  ok(root, 'wave', 'sync');
  validatedCandidate(root);
  // The roadmap text changes after activation; the reviewer is still held to the frozen lines.
  write(root, 'ROADMAP.yaml', { version: 1, project: { name: 'Fixture' }, phases: [{ id: 'a', title: 'Fixture a', outcome: 'README announces the feature', priority: 'P2', depends_on: [], done_when: ['Something else'] }] });
  ok(root, 'wave', 'sync');
  return root;
}

const artifacts = (root) => (existsSync(path.join(root, '.riff-data/reviews')) ? readdirSync(path.join(root, '.riff-data/reviews')) : []);

test('a passing functional answer that skips an acceptance line makes the reviewer unusable and writes no artifact', () => {
  const root = threeLinePhase();
  write(root, '.fixture-home/fake-answer.json', answer([line(1, 'met'), line(2, 'met')]));
  const result = cli(root, {}, 'review', 'run', '--type', 'functional');
  assert.notEqual(result.status, 0, result.text);
  assert.match(result.text, /no reviewer in the chain could run: agy:gemini-4-neon-high@high \(invalid-output: .*one entry per done_when line/);
  // One retry, then the reviewer counts as unavailable; both calls saw the numbered frozen lines.
  assert.deepEqual(calls(root), ['agy numbered', 'agy numbered']);
  assert.deepEqual(artifacts(root), []);
});

test('an unmet line fails the review without a finding, and unverifiable lines are kept and counted', () => {
  const root = threeLinePhase();
  write(root, '.fixture-home/fake-answer.json', answer([line(1, 'met'), line(2, 'unverifiable'), line(3, 'met')]));
  const passed = review(root, '--type', 'functional');
  assert.equal(passed.status, 'pass');
  assert.equal(passed.unverifiable, 1);
  const artifact = read(root, passed.artifact);
  assert.deepEqual(artifact.criteria.map((entry) => entry.verdict), ['met', 'unverifiable', 'met']);
  // An artifact written before this phase, without criteria, is still accepted by the record command.
  const { criteria, ...older } = artifact;
  write(root, passed.artifact, older);
  // Since P-016 a record command takes only an artifact whose hash riff review run noted.
  noteWrittenArtifact(root, passed.artifact, { type: 'functional', candidate: older.candidate, runAt: older.runAt });
  assert.equal(record(root, passed.record).status, 0);
  git(root, 'checkout', '--', 'ROADMAP.yaml');
  write(root, 'README.md', 'feature, second try\n');
  git(root, 'add', '--', 'README.md');
  ok(root, 'wave', 'validate', 'a', '--run', '--command', JSON.stringify([process.execPath, '-e', '0']), '--paths', '["README.md"]');
  write(root, '.fixture-home/fake-answer.json', answer([line(1, 'met'), line(2, 'unmet'), line(3, 'met')]));
  const failed = review(root, '--type', 'functional');
  assert.equal(failed.status, 'fail');
  assert.deepEqual(failed.findings, []);
  assert.equal(failed.unverifiable, 0);
});
