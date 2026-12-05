import assert from 'node:assert/strict';
import test from 'node:test';
import { calls, cleanup, commit, enroll, fixture, git, ok, plan, record, review, validatedCandidate, write } from './helpers/reviewers.mjs';

test.after(cleanup);

test('a finding deferred to a security expert lets phases and delivery continue, is passed to later reviewers and is listed at the end', () => {
  const root = fixture();
  enroll(root);
  assert.equal(record(root, review(root, '--type', 'discovery').record).status, 0);
  git(root, 'add', '--', 'docs/specs/readiness.json');
  commit(root, 'Dossier');
  plan(root, { 'codex:gpt-6.1-sol': 'pass-with-high' });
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
