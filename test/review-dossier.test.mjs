import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { adjustDossierVerdict } from '../riff/lib/review/targets/discovery.mjs';
import { areas, cleanup, commit, fixture, git, ok, read, record, review, write } from './helpers/reviewers.mjs';

test.after(cleanup);

const RIFF = fileURLToPath(new URL('../riff/', import.meta.url));

// A declared stand-in reviewer: logs each prompt, then answers the verdict held in `.fixture-home/answer.json`.
const STUB = `const fs = require('node:fs');
const [log, answer] = process.argv.slice(2);
fs.appendFileSync(log, JSON.stringify(fs.readFileSync(0, 'utf8')) + '\\n');
console.log(fs.readFileSync(answer, 'utf8'));
`;

function answer(root, findings) {
  const blocking = findings.some((finding) => ['HIGH', 'CRITICAL'].includes(finding.severity));
  write(root, '.fixture-home/answer.json', { status: blocking ? 'fail' : 'pass', summary: 'Stand-in reviewer read the dossier.', evidence: ['PROJECT.md:1'],
    findings: findings.map((finding) => ({ location: 'ROADMAP.yaml:1', evidence: 'Stand-in.', recommendation: 'Settle it.', ...finding })) });
}

const lastPrompt = (root) => JSON.parse(readFileSync(path.join(root, '.fixture-home/stub.log'), 'utf8').trim().split('\n').at(-1));

// Nine phases in a line: only the first is ready next. The dossier is enrolled but never snapshotted by hand.
function nineDossier() {
  const root = fixture();
  const phases = Array.from({ length: 9 }, (_, index) => ({ id: `P-00${index + 1}`, title: `Step ${index + 1}`, outcome: `Outcome ${index + 1}`, priority: 'P1',
    depends_on: index ? [`P-00${index}`] : [], done_when: [`Step ${index + 1} works`], verify: ['node -e 0'] }));
  write(root, 'ROADMAP.yaml', { version: 1, project: { name: 'Fixture' }, phases });
  write(root, 'docs/specs/readiness.json', { version: 1, areas: Object.fromEntries(areas.map((area) => [area, { files: ['PROJECT.md'] }])) });
  git(root, 'add', '--', 'ROADMAP.yaml', 'docs/specs/readiness.json');
  commit(root, 'Nine phases');
  ok(root, 'wave', 'sync');
  write(root, '.fixture-home/stub.cjs', STUB);
  const entry = { via: 'command', argv: [process.execPath, path.join(root, '.fixture-home/stub.cjs'), path.join(root, '.fixture-home/stub.log'), path.join(root, '.fixture-home/answer.json')], family: 'stand-in', model: 'stub' };
  write(root, '.riff-data/config.json', { ...read(root, '.riff-data/config.json'), reviewers: { roles: { discovery: [entry] } } });
  return root;
}

const kept = (root, phase) => JSON.parse(ok(root, 'wave', 'context', phase)).dossierFindings;

test('one command snapshots and reviews the dossier; a gap in the ninth phase is lowered and shown when that phase starts', () => {
  const root = nineDossier();
  answer(root, [{ severity: 'HIGH', title: '[P-001] First step has no data model' }, { severity: 'HIGH', title: '[P-009] Ninth step contradicts the roadmap' }]);
  const failed = review(root, '--type', 'discovery');
  assert.equal(read(root, '.riff-data/state.json').discovery.digest, failed.artifact ? read(root, failed.artifact).candidate : null);
  assert.match(lastPrompt(root), /Phases ready next[^\n]*\n- P-001 /);
  assert.doesNotMatch(lastPrompt(root).split('Phases ready next')[1].split('\n\n')[0], /P-009/);
  assert.equal(failed.status, 'fail');
  const findings = read(root, failed.artifact).findings;
  assert.deepEqual(findings.map((finding) => [finding.phase, finding.severity, finding.original_severity]), [['P-001', 'HIGH', undefined], ['P-009', 'MEDIUM', 'HIGH']]);
  assert.equal(record(root, failed.record).status, 0);
  assert.deepEqual(kept(root, 'P-009').map((finding) => finding.title), ['[P-009] Ninth step contradicts the roadmap']);
  assert.deepEqual(kept(root, 'P-005'), []);

  // The dossier is revised once; the next review takes the new snapshot itself and passes on the lowered gap alone.
  write(root, 'PROJECT.md', 'Fixture contract with a data model\n');
  answer(root, [{ severity: 'HIGH', title: '[P-009] Ninth step contradicts the roadmap' }]);
  const passed = review(root, '--type', 'discovery');
  assert.equal(passed.status, 'pass');
  assert.equal(record(root, passed.record).status, 0);
  ok(root, 'discovery', 'check');
  assert.equal(kept(root, 'P-009')[0].original_severity, 'HIGH');

  // A scoped review of an edit to the second step lists the kept gap of the untouched ninth step;
  // the reviewer confirms it, so it stays kept.
  write(root, 'PROJECT.md', 'Fixture contract with a data model and a revised second step\n');
  answer(root, [{ severity: 'HIGH', title: '[P-009] Ninth step contradicts the roadmap' }]);
  const confirmed = review(root, '--type', 'discovery');
  assert.match(lastPrompt(root), /Scoped review of an evolution/);
  assert.match(lastPrompt(root), /Kept findings[^\n]*\n- HIGH: \[P-009\] Ninth step contradicts the roadmap/);
  assert.equal(confirmed.status, 'pass');
  assert.equal(record(root, confirmed.record).status, 0);
  assert.deepEqual(kept(root, 'P-009').map((finding) => [finding.title, finding.original_severity]), [['[P-009] Ninth step contradicts the roadmap', 'HIGH']]);

  // A scoped review that drops it clears it from the context.
  write(root, 'PROJECT.md', 'Fixture contract with a data model and the ninth step settled\n');
  answer(root, []);
  assert.equal(record(root, review(root, '--type', 'discovery').record).status, 0);
  assert.match(lastPrompt(root), /Kept findings[^\n]*\n- HIGH: \[P-009\] /);
  assert.deepEqual(kept(root, 'P-009'), []);
});

test('only a HIGH finding about a phase that is not ready next is lowered', () => {
  const cases = [
    ['[dossier] Stories and roadmap disagree', 'HIGH', null, 'HIGH'],
    ['No marker at all', 'HIGH', null, 'HIGH'],
    ['[P-404] Unknown phase', 'HIGH', null, 'HIGH'],
    ['[P-001] Ready phase gap', 'HIGH', 'P-001', 'HIGH'],
    ['[P-009] Later phase gap', 'HIGH', 'P-009', 'MEDIUM'],
    ['[p-009]  Later phase, loose marker', 'HIGH', 'P-009', 'MEDIUM'],
    ['[P-009] Later phase data loss', 'CRITICAL', 'P-009', 'CRITICAL'],
    ['[P-009] Later phase nit', 'LOW', 'P-009', 'LOW'],
  ];
  for (const [title, severity, phase, after] of cases) {
    const verdict = adjustDossierVerdict({ status: 'fail', summary: 's', evidence: ['e'], findings: [{ severity, title }] }, ['P-001', 'P-002', 'P-009'], new Set(['P-001']));
    const [finding] = verdict.findings;
    assert.deepEqual([finding.phase, finding.severity, finding.original_severity], [phase, after, after === severity ? undefined : severity], title);
    assert.equal(verdict.status, ['HIGH', 'CRITICAL'].includes(after) ? 'fail' : 'pass', title);
  }
});

test('the planning references ask for one dossier review after the last edit, with two failed rounds at most', () => {
  for (const file of ['references/discovery.md', 'references/evolution.md', 'skills/evolve/SKILL.md']) {
    const text = readFileSync(path.join(RIFF, file), 'utf8');
    assert.match(text, /once, after the last edit of the session/, file);
    assert.match(text, /[Tt]wo failed (?:dossier )?(?:review )?rounds/, file);
    assert.doesNotMatch(text, /after each (?:change|edit)|snapshotted and reviewed again/, file);
  }
});
