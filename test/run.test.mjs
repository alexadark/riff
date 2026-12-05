import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { cleanup, cli, commit, fixture, git, ok, read, write } from './helpers/reviewers.mjs';

test.after(cleanup);

const events = (root, type) => readFileSync(path.join(root, '.riff-data/events.ndjson'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((entry) => entry.type === type);

test('wave activate opens a run or continues the open one, riff run status shows it, riff run close and a passing finish --check close it, and ids are never reused', () => {
  const root = fixture();
  write(root, 'ROADMAP.yaml', { version: 1, project: { name: 'Fixture' }, phases: ['a', 'b'].map((id) => ({ id, title: `Fixture ${id}`, outcome: `${id} works`, priority: 'P2', depends_on: [], owns: [`src/${id}`] })) });
  git(root, 'add', '--', 'ROADMAP.yaml');
  commit(root, 'Batch roadmap');
  ok(root, 'wave', 'sync');
  assert.equal(read(root, '.riff-data/state.json').runs, undefined, 'the state key is added only when a run opens');
  assert.match(ok(root, 'run', 'status'), /No run is open\./);

  ok(root, 'wave', 'activate', 'a');
  ok(root, 'wave', 'activate', 'b');
  const runs = read(root, '.riff-data/state.json').runs;
  assert.deepEqual(runs, { current: { id: 'R-0001', started_at: runs.current.started_at, driver: null, heartbeat_at: null, skipped_reviewers: {}, review_counts: {} }, last_id: 1 });
  assert.deepEqual(events(root, 'run_started').map((entry) => [entry.id, entry.driver]), [['R-0001', null]]);
  assert.deepEqual(JSON.parse(ok(root, 'run', 'status', '--json')).current.id, 'R-0001');
  assert.match(ok(root, 'run', 'status'), /Run R-0001 open since .*\nReviews: none\nSkipped reviewers: none/);

  assert.match(ok(root, 'run', 'close'), /Closed run R-0001\./);
  assert.deepEqual(events(root, 'run_finished').map((entry) => [entry.id, entry.counts]), [['R-0001', {}]]);
  assert.match(ok(root, 'run', 'close'), /No run is open\./);

  // The next activation opens a new run with the next id; a passing finish --check closes it.
  const state = read(root, '.riff-data/state.json');
  for (const phase of state.phases) phase.status = 'skipped';
  state.activeWave = null;
  write(root, '.riff-data/state.json', state);
  write(root, 'ROADMAP.yaml', { version: 1, project: { name: 'Fixture' }, phases: [...state.phases.map(({ id }) => ({ id, title: `Fixture ${id}`, outcome: `${id} works`, priority: 'P2', depends_on: [], owns: [`src/${id}`] })), { id: 'c', title: 'Fixture c', outcome: 'c works', priority: 'P2', depends_on: [] }] });
  ok(root, 'wave', 'sync');
  ok(root, 'wave', 'activate', 'c');
  assert.equal(read(root, '.riff-data/state.json').runs.current.id, 'R-0002');
  const refused = cli(root, {}, 'finish', '--check');
  assert.notEqual(refused.status, 0, refused.text);
  assert.equal(read(root, '.riff-data/state.json').runs.current.id, 'R-0002', 'a failing check leaves the run open');
  const finished = read(root, '.riff-data/state.json');
  finished.phases.find((phase) => phase.id === 'c').status = 'skipped';
  finished.activeWave = null;
  write(root, '.riff-data/state.json', finished);
  git(root, 'add', '--', 'ROADMAP.yaml');
  commit(root, 'Roadmap c');
  assert.match(ok(root, 'finish', '--check'), /Ready for explicit Git finalization[\s\S]*Closed run R-0002\./);
  assert.deepEqual(read(root, '.riff-data/state.json').runs, { current: null, last_id: 2 });
  assert.deepEqual(events(root, 'run_finished').map((entry) => entry.id), ['R-0001', 'R-0002']);
});
