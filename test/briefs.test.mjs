import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { cleanup, gitCommit, improvementPass, lifecycleFixture, proofFile, roadmapFixture, runCli, runCliFailure, writeJson } from './helpers/cli.mjs';

test.after(cleanup);

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const stateOf = (root) => JSON.parse(readFileSync(path.join(root, '.riff-data', 'state.json'), 'utf8'));
const eventsOf = (root, type) => readFileSync(path.join(root, '.riff-data', 'events.ndjson'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.type === type);

const PHASES = [
  { id: 'a', title: 'Checkout', outcome: 'A buyer pays for one item.', priority: 'P1', depends_on: [], owns: ['src/checkout', 'test/checkout.test.mjs'], done_when: ['The buyer sees a receipt', 'A refused card shows the reason'], verify: ['node --test test/checkout.test.mjs', 'Open the checkout page and pay with the test card'] },
  { id: 'b', title: 'Search', outcome: 'A buyer finds an item by name.', priority: 'P1', depends_on: [], owns: ['src/search'], done_when: ['A name returns the item'], verify: ['node --test test/search.test.mjs'] },
];

function project() {
  const root = lifecycleFixture();
  roadmapFixture(root, PHASES);
  return root;
}

test('riff brief make writes the brief from the template and the state, the same bytes twice', () => {
  const root = project();
  runCli(root, 'wave', 'activate', 'a');
  runCli(root, 'wave', 'activate', 'b');
  const printed = runCli(root, 'brief', 'make', 'a');
  assert.match(printed, /^Brief for a written to \.riff-data\/briefs\/a\.md\.\n/);
  const file = path.join(root, '.riff-data', 'briefs', 'a.md');
  const first = readFileSync(file, 'utf8');
  runCli(root, 'brief', 'make', 'a');
  assert.equal(readFileSync(file, 'utf8'), first, 'the same state gives the same bytes');
  const template = readFileSync(path.join(import.meta.dirname, '..', 'riff', 'references', 'brief-template.md'), 'utf8');
  for (const heading of template.match(/^## .+$/gm)) assert.ok(first.includes(`${heading}\n`), `the brief keeps the template heading ${heading}`);
  for (const text of [
    '# Brief for a: Checkout', 'A buyer pays for one item.',
    '1. The buyer sees a receipt', '2. A refused card shows the reason',
    '- `node --test test/checkout.test.mjs`', '- `Open the checkout page and pay with the test card`',
    '- `src/checkout`', '- `test/checkout.test.mjs`',
    '- `PROJECT.md`', '- `ROADMAP.yaml`', '- `docs/specs/`', '- `src/search` (phase b)',
    'riff brief check FILE', '"missing_facts"',
  ]) assert.ok(first.includes(text), `the brief holds ${text}\n${first}`);
  assert.ok(!first.includes(root), 'no absolute path of this machine');
  assert.doesNotMatch(first, /\d{4}-\d{2}-\d{2}/, 'no date');
  assert.doesNotMatch(first, /\{\{/, 'every placeholder is filled');
  assert.match(runCliFailure(root, 'brief', 'make', 'zz'), /unknown phase zz/);
});

test('riff brief check validates the fixed report shape and records the missing facts with the phase', () => {
  const root = project();
  runCli(root, 'wave', 'activate', 'a');
  const report = { phase: 'a', branch: 'wave/a', commits: ['0123456789abcdef0123456789abcdef01234567'], checks: [{ command: 'node --test test/checkout.test.mjs', exit: 0 }], missing_facts: ['The roadmap does not say which currency the receipt shows'] };
  const file = path.join(root, 'report.json');
  const cases = [
    [{ ...report, phase: undefined }, /phase must be a phase id/],
    [{ ...report, phase: 'zz' }, /unknown phase zz/],
    [{ ...report, branch: '' }, /branch must be a non-empty string/],
    [{ ...report, commits: 'abc' }, /commits must be a list of commit hashes/],
    [{ ...report, commits: ['not a hash'] }, /commits\[0\] must be a commit hash/],
    [{ ...report, checks: [{ command: 'npm test' }] }, /checks\[0\]\.exit must be an integer/],
    [{ ...report, checks: [{ command: '', exit: 0 }] }, /checks\[0\]\.command must be a non-empty string/],
    [{ ...report, missing_facts: 'none' }, /missing_facts must be a list of strings/],
    [{ ...report, notes: 'extra' }, /notes isn't a field of a worker report/],
  ];
  for (const [value, message] of cases) {
    writeJson(file, value);
    assert.match(runCliFailure(root, 'brief', 'check', 'report.json'), message);
  }
  assert.equal(stateOf(root).phases.find((phase) => phase.id === 'a').missingFacts, undefined, 'a refused report records nothing');
  writeJson(file, report);
  assert.equal(runCli(root, 'brief', 'check', 'report.json'), 'Worker report for a is valid: branch wave/a, 1 commit, 1 check (all passed), 1 missing fact recorded.\n');
  runCli(root, 'brief', 'check', 'report.json');
  assert.deepEqual(stateOf(root).phases.find((phase) => phase.id === 'a').missingFacts, ['The roadmap does not say which currency the receipt shows'], 'a fact reported twice is kept once');
  assert.equal(eventsOf(root, 'worker_report').length, 2);
});

test('the final report lists the missing facts of each phase', () => {
  const root = lifecycleFixture();
  roadmapFixture(root, [{ id: 'a', title: 'a', outcome: 'Visible result', priority: 'P1', depends_on: [] }]);
  runCli(root, 'wave', 'activate', 'a');
  writeJson(path.join(root, 'report.json'), { phase: 'a', branch: 'wave/a', commits: [], checks: [], missing_facts: ['Which page the result appears on'] });
  writeFileSync(path.join(root, '.git', 'info', 'exclude'), 'report.json\n', { flag: 'a' });
  runCli(root, 'brief', 'check', 'report.json');
  git(root, 'add', '--', 'ROADMAP.yaml');
  runCli(root, 'wave', 'validate', 'a', '--run', '--command', JSON.stringify(['node', '-e', 'console.log("pass")']), '--paths', JSON.stringify(['ROADMAP.yaml']));
  const proof = proofFile(root, 'functional', git(root, 'write-tree'));
  runCli(root, 'wave', 'review', 'a', '--type', 'functional', '--status', 'pass', '--summary', 'Reviewed', '--evidence', proof);
  improvementPass(root, 'a');
  assert.equal(gitCommit(root, '--allow-empty', '-m', 'Build a').status, 0);
  runCli(root, 'wave', 'complete', 'a', '--commit', 'HEAD');
  runCli(root, 'finish', '--check');
  const finalReport = readFileSync(path.join(root, '.riff-data', 'final-reports', 'R-0001.md'), 'utf8');
  assert.match(finalReport, /\n## Missing facts\n- a: Which page the result appears on\n/);
});
