import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { cleanup, cli } from './helpers/reviewers.mjs';
import { REPOSITORY } from './helpers/cli.mjs';
import { driveInChild, execute, setupProject } from './fixtures/twelve-phases/driver.mjs';

test.after(cleanup);

const FIELDS = ['action', 'phase', 'role', 'profile', 'brief', 'command', 'reason'];

// Every file of the state folder with its content hash, to prove a command wrote nothing there.
function snapshot(directory) {
  const entries = {};
  const walk = (folder) => {
    for (const name of readdirSync(folder).sort()) {
      const file = path.join(folder, name);
      if (statSync(file).isDirectory()) walk(file);
      else entries[path.relative(directory, file)] = createHash('sha256').update(readFileSync(file)).digest('hex');
    }
  };
  walk(directory);
  return entries;
}

test('riff next --json prints one action from the contract list, the same bytes twice, and writes nothing', () => {
  const root = setupProject();
  const state = path.join(root, '.riff-data');
  const before = snapshot(state);
  const first = cli(root, {}, 'next', '--json');
  const second = cli(root, {}, 'next', '--json');
  assert.equal(first.status, 0, first.text);
  assert.equal(second.stdout, first.stdout);
  assert.deepEqual(snapshot(state), before);
  const action = JSON.parse(first.stdout);
  assert.deepEqual(Object.keys(action), FIELDS);
  assert.deepEqual(action, { action: 'activate', phase: 'p01', role: null, profile: null, brief: null, command: ['wave', 'activate', 'p01'], reason: action.reason });
  // The command it names does the writing; the next call then moves on.
  execute(root, action);
  const next = JSON.parse(cli(root, {}, 'next', '--json').stdout);
  assert.deepEqual([next.action, next.phase, next.command], ['expect-red', 'p01', ['wave', 'validate', 'p01', '--expect-red']]);
  assert.match(cli(root, {}, 'next').stdout, /^expect-red p01: .+\n {2}riff wave validate p01 --expect-red\n$/);
});

test('on the twelve-phase fixture a driver that only executes the returned actions reaches the final report, twice the same way', async () => {
  const runs = await Promise.all([driveInChild(), driveInChild()]);
  for (const { actions, after } of runs) {
    assert.equal(actions.at(-1).action, 'final-report', JSON.stringify(actions.at(-1)));
    assert.deepEqual(actions.at(-1).command, ['finish', '--check']);
    assert.equal(actions.filter((action) => action.action === 'stop').length, 0);
    // The batch, the sensitive phase and the last phase's improvement pass were all driven by the pilot.
    assert.ok(actions.some((action) => action.action === 'review' && action.command.includes('p03,p04')));
    assert.ok(actions.some((action) => action.action === 'review' && action.phase === 'p06' && action.command.includes('functional,security')));
    assert.ok(actions.some((action) => action.action === 'improve' && action.phase === 'p12'));
    assert.equal(actions.filter((action) => action.action === 'complete').length, 12);
    assert.equal(actions.find((action) => action.action === 'build').role, 'whole-phase');
    // The final report names the finish command, which closes the run; the pilot then has nothing left to do.
    assert.equal(after.action, 'stop');
    assert.match(after.reason, /No run is open and the roadmap is complete/);
  }
  assert.deepEqual(runs[1].actions, runs[0].actions);
});

test('the wave skill loops on riff next, and neither the help nor DEFERRED.md calls the command deferred', () => {
  const skill = readFileSync(path.join(REPOSITORY, 'riff', 'skills', 'wave', 'SKILL.md'), 'utf8');
  assert.match(skill, /^name: wave$/m);
  assert.match(skill, /riff next --json/);
  const help = cli(REPOSITORY, {}, '--help').stdout;
  assert.match(help, /^ {2}riff next \[--json\]/m);
  assert.doesNotMatch(help, /never provides a public next command/);
  const deferred = readFileSync(path.join(REPOSITORY, 'DEFERRED.md'), 'utf8');
  assert.doesNotMatch(deferred.split('## Planned for version 2')[0], /riff next/);
});
