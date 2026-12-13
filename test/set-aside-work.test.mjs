import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { nextAction } from '../riff/lib/pilot/index.mjs';
import { execute, riff, setupProject } from './fixtures/twelve-phases/driver.mjs';
import { baseEnv, cleanup, cli, FAKE, git } from './helpers/reviewers.mjs';

test.after(cleanup);

// A phase set aside for the run leaves a clean checkout, its work is kept under refs/riff/set-aside/<phase>, the run
// reaches its final report, and `riff wave restore` puts the work back as it was.

// The stand-in reviewers, with one addition: a `<type>:<phase>` entry of fake-failing.json gives the findings of each
// successive review of that phase and type; its last entry repeats.
const FAILING = FAKE.replace("const body = behavior === 'invalid'", `const failing = (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'fake-failing.json'), 'utf8')); } catch { return {}; } })();
const reviewed = (prompt.match(/^Phase (\\S+):/m) || [])[1];
const reviewType = (prompt.match(/Review type: (\\w+)/) || [])[1];
const failRounds = reviewed ? failing[reviewType + ':' + reviewed] : null;
if (failRounds) {
  const counter = path.join(dir, 'fake-round-' + reviewType + '-' + reviewed);
  const seen = fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0;
  fs.writeFileSync(counter, String(seen + 1));
  verdicts.pass = { status: 'fail', summary: 'Fake reviewer found blocking findings.', evidence: ['Read the staged diff.'], findings: failRounds[Math.min(seen, failRounds.length - 1)] };
}
const body = behavior === 'invalid'`);

const HIGH = { severity: 'HIGH', title: 'Missing input check', location: 'src/file.txt:1', evidence: 'Seen in the diff.', recommendation: 'Fix it.' };
const commitAll = (root, message) => git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message);

// The twelve-phase fixture. `owns` rewrites the owned paths of a phase (null removes them), `files` adds tracked files,
// `ignore` adds .gitignore lines, all committed before the roadmap is synchronized again.
function project({ owns = {}, files = {}, ignore = [], failing = {}, contract = null } = {}) {
  const root = setupProject();
  for (const via of ['codex', 'claude', 'opencode', 'agy']) writeFileSync(path.join(root, `.fixture-home/fake-${via}`), FAILING);
  writeFileSync(path.join(root, '.fixture-home/fake-failing.json'), JSON.stringify(failing));
  let roadmap = readFileSync(path.join(root, 'ROADMAP.yaml'), 'utf8');
  for (const [id, list] of Object.entries(owns)) roadmap = roadmap.replace(`    owns: [src/${id}.txt]\n`, list ? `    owns: [${list.join(', ')}]\n` : '');
  writeFileSync(path.join(root, 'ROADMAP.yaml'), roadmap);
  for (const [file, text] of Object.entries(files)) put(root, file, text);
  if (ignore.length) writeFileSync(path.join(root, '.gitignore'), `${readFileSync(path.join(root, '.gitignore'), 'utf8')}${ignore.join('\n')}\n`);
  if (contract) put(root, 'docs/specs/run-contract.json', `${JSON.stringify({ version: 1, ...contract }, null, 2)}\n`);
  git(root, 'add', '-A');
  commitAll(root, 'Fixture setup');
  riff(root, 'wave', 'sync');
  return root;
}

function put(root, file, text) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}
const stage = (root, file, text) => { put(root, file, text); git(root, 'add', '--', file); };
const read = (root, file) => readFileSync(path.join(root, file), 'utf8');
const state = (root) => JSON.parse(read(root, '.riff-data/state.json'));
const phaseOf = (root, id) => state(root).phases.find((item) => item.id === id);
// `git status --porcelain` without trimming, every untracked file listed.
const status = (root, files = []) => execFileSync('git', ['status', '--porcelain', '--untracked-files=all', ...(files.length ? ['--', ...files] : [])], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean).sort();

// Asks the pilot and executes each action until `until(action)` holds (that action is returned unexecuted) or the
// final report. `act(action)` may take an action over. A stop or the same action twice in a row fails.
function drive(root, until, act = () => false) {
  const saved = { ...process.env };
  Object.assign(process.env, baseEnv(root));
  const actions = [];
  try {
    while (actions.length < 200) {
      const action = nextAction(root);
      assert.notEqual(action.action, 'stop', JSON.stringify(action));
      assert.notDeepEqual(action, actions.at(-1), `the pilot repeated ${JSON.stringify(action)}`);
      actions.push(action);
      if (until(action) || action.action === 'final-report') return action;
      if (!act(action)) execute(root, action);
    }
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
  throw new Error('no end after 200 actions');
}

// What the agent does when a review asks for a fix: it rewrites the phase's file and stages it.
const fixer = (root) => (action) => {
  if (action.action !== 'fix' || action.command !== null) return false;
  stage(root, `src/${action.phase}.txt`, `${action.phase} corrected ${Date.now()}\n`);
  return true;
};

const setAsideAction = (item) => item.action === 'set-aside';
const buildOf = (id) => (item) => item.action === 'build' && item.phase === id;
const blockCommand = (id, verb, kind) => ['wave', verb, id, '--kind', kind, '--reason', `${id} waits for an answer the run can't give`];

// One row per case of the brief. `until` names the action at which the phase stops; `work` puts the phase's work and
// the files that aren't its own in the checkout; `stop` is the command, or null for the pilot's own set-aside command.
// `mine` lists the phase's files; `others` the porcelain lines left after the stop; `keep` the files whose bytes must
// not change (ignored ones included); `cleanup` what the owner removes before the final report.
// A phase without `owns` never runs in a batch (canRunBeside requires owned paths), so "batch, without owns" has no row.
const ROWS = [
  {
    row: 'A: parked at its review limit, alone, with owns, staged work only',
    phase: 'p01', setup: { failing: { 'functional:p01': [[HIGH]] }, contract: { on_review_limit: 'park' } },
    until: setAsideAction, work: () => {}, stop: null,
    mine: ['src/p01.txt'], others: [], keep: [], cleanup: [], sameTree: true,
  },
  {
    row: 'B: parked at its review limit, alone, without owns, staged work with its validation recorded',
    phase: 'p01', setup: { owns: { p01: null }, failing: { 'functional:p01': [[HIGH]] }, contract: { on_review_limit: 'park' } },
    until: setAsideAction, work: () => {}, stop: null,
    mine: ['src/p01.txt'], others: [], keep: [], cleanup: [], sameTree: true, ownerPath: true,
  },
  {
    row: 'C: blocked alone, with owns, one new file never staged, beside an older untracked file and an ignored file',
    phase: 'p01', setup: { owns: { p01: ['src'] }, ignore: ['*.log'] },
    before: (root) => { put(root, 'src/old-notes.txt', 'there before the phase\n'); put(root, 'src/debug.log', 'ignored\n'); },
    until: buildOf('p01'), work: (root) => put(root, 'src/p01.txt', 'p01 never staged\n'), stop: blockCommand('p01', 'block', 'third-party-verification'),
    mine: ['src/p01.txt'], others: ['?? src/old-notes.txt'], keep: ['src/old-notes.txt', 'src/debug.log'], cleanup: ['src/old-notes.txt'], sameTree: true,
  },
  {
    row: 'D: blocked alone, without owns, an unstaged change and a new untracked file, no validation, beside older changes',
    phase: 'p01', setup: { owns: { p01: null }, files: { 'docs/guide.txt': 'guide\n' } },
    before: (root) => { put(root, 'scratch/old.txt', 'there before the phase\n'); put(root, 'taste.md', `${read(root, 'taste.md')}edited before the phase\n`); },
    until: buildOf('p01'), work: (root) => { put(root, 'docs/guide.txt', 'guide edited by p01\n'); put(root, 'notes/p01-draft.txt', 'p01 draft\n'); },
    stop: blockCommand('p01', 'block', 'credentials-or-access'),
    mine: ['docs/guide.txt', 'notes/p01-draft.txt'], others: [' M taste.md', '?? scratch/old.txt'], keep: ['scratch/old.txt', 'taste.md'], cleanup: ['scratch/old.txt', 'taste.md'], sameTree: true,
  },
  {
    row: 'E: awaiting alone, with owns, staged and unstaged in one file, a staged deletion, a staged new file, an untracked file and an untracked link to a folder',
    phase: 'p01', setup: { owns: { p01: ['src'] }, files: { 'src/base.txt': 'base\n', 'src/legacy.txt': 'legacy\n', 'src/renewed.txt': 'first version\n' } },
    until: buildOf('p01'),
    work: (root) => {
      stage(root, 'src/base.txt', 'base staged by p01\n');
      put(root, 'src/base.txt', 'base staged by p01, then edited\n');
      git(root, 'rm', '-q', '--', 'src/legacy.txt');
      // Deleted in the index, then written again without staging: one path, staged deletion and untracked file.
      git(root, 'rm', '-q', '--', 'src/renewed.txt');
      put(root, 'src/renewed.txt', 'second version\n');
      stage(root, 'src/p01.txt', 'p01\n');
      put(root, 'src/scratch.txt', 'p01 scratch\n');
      symlinkSync('..', path.join(root, 'src/up'));
    },
    stop: blockCommand('p01', 'await', 'third-party-verification'),
    mine: ['src/base.txt', 'src/legacy.txt', 'src/p01.txt', 'src/renewed.txt', 'src/scratch.txt', 'src/up'], others: [], keep: [], cleanup: [], sameTree: true,
    after: (root) => { assert.equal(readlinkSync(path.join(root, 'src/up')), '..'); assert.equal(read(root, 'src/renewed.txt'), 'second version\n'); },
  },
  {
    row: 'F: parked in a batch of two, with owns, staged and unstaged work, beside the other member\'s staged and untracked files',
    phase: 'p03', setup: { failing: { 'functional:p03': [[HIGH]] }, contract: { on_review_limit: 'park' } },
    until: setAsideAction,
    work: (root) => { put(root, 'src/p03.txt', `${read(root, 'src/p03.txt')}edited after the review\n`); put(root, 'notes/p04-draft.txt', 'p04 draft\n'); },
    stop: null,
    mine: ['src/p03.txt'], others: ['A  src/p04.txt', '?? notes/p04-draft.txt'], keep: ['src/p04.txt', 'notes/p04-draft.txt'], cleanup: ['notes/p04-draft.txt'],
  },
  {
    row: 'G: blocked in a batch of two, with owns, staged work and an untracked file, beside the other member\'s staged file',
    phase: 'p03', setup: { owns: { p03: ['src/p03.txt', 'notes/p03'] }, files: { 'config/shared.txt': 'shared\n' } },
    until: buildOf('p03'),
    work: (root) => {
      stage(root, 'src/p03.txt', 'p03\n'); put(root, 'notes/p03/draft.txt', 'p03 draft\n'); stage(root, 'src/p04.txt', 'p04\n');
      // A file outside its owned paths that the phase needs, with the contract decision that says why.
      riff(root, 'wave', 'decision', 'p03', '--type', 'contract', '--note', 'p03 needs one more line in config/shared.txt');
      stage(root, 'config/shared.txt', 'shared\nline of p03\n');
    },
    stop: blockCommand('p03', 'block', 'third-party-verification'),
    mine: ['src/p03.txt', 'notes/p03/draft.txt', 'config/shared.txt'], others: ['A  src/p04.txt'], keep: ['src/p04.txt'], cleanup: [],
  },
  {
    row: 'H: blocked alone, with owns, staged work and a file outside its owned paths that its contract decision names',
    phase: 'p01', setup: { files: { 'config/shared.txt': 'shared\n' } },
    until: buildOf('p01'),
    work: (root) => {
      stage(root, 'src/p01.txt', 'p01\n');
      riff(root, 'wave', 'decision', 'p01', '--type', 'contract', '--note', 'p01 needs one more line in config/shared.txt');
      stage(root, 'config/shared.txt', 'shared\nline of p01\n');
      put(root, 'config/shared.txt', 'shared\nline of p01\nand an unstaged one\n');
    },
    stop: blockCommand('p01', 'block', 'third-party-verification'),
    mine: ['src/p01.txt', 'config/shared.txt'], others: [], keep: [], cleanup: [], sameTree: true,
  },
];

test('a phase set aside, alone or in a batch, with or without owns, leaves a clean checkout, keeps its work, reaches the final report and is restored', () => {
  for (const spec of ROWS) {
    const { row, phase: id } = spec;
    const root = project(spec.setup);
    spec.before?.(root);
    const at = drive(root, spec.until, fixer(root));
    assert.ok(spec.until(at), `${row}: reached ${JSON.stringify(at)}`);
    spec.work(root);
    const before = { status: status(root, spec.mine), tree: git(root, 'write-tree'), head: git(root, 'rev-parse', 'HEAD') };
    const kept = Object.fromEntries(spec.keep.map((file) => [file, read(root, file)]));
    const output = riff(root, ...(spec.stop ?? at.command));

    // 1. Nothing of the phase is left; only the files that aren't its own, byte for byte.
    assert.deepEqual(status(root), [...spec.others].sort(), `${row}: status after the stop`);
    for (const [file, text] of Object.entries(kept)) assert.equal(read(root, file), text, `${row}: ${file} changed`);

    // 2. The work is kept under its ref and recorded on the phase; the stop prints the restore command and its commit.
    const ref = `refs/riff/set-aside/${id}`;
    const record = phaseOf(root, id).keptWork;
    assert.equal(record.ref, ref, row);
    assert.equal(git(root, 'rev-parse', '--verify', ref), record.commit, row);
    assert.match(output, new RegExp(`riff wave restore ${id}\\b`), `${row}: ${output}`);
    assert.ok(output.includes(before.head.slice(0, 12)), `${row}: the stop names the commit of the stop: ${output}`);

    // 3. The owner removes what isn't the phase's, and `riff next` alone leads to the final report.
    for (const file of spec.cleanup) {
      if (git(root, 'ls-files', '--', file)) git(root, 'checkout', '--', file);
      else rmSync(path.join(root, file), { force: true });
    }
    const last = drive(root, () => false, fixer(root));
    assert.equal(last.action, 'final-report', `${row}: ${JSON.stringify(last)}`);
    const finished = cli(root, {}, ...last.command);
    assert.equal(finished.status, 0, `${row}: ${finished.text}`);
    const report = read(root, finished.stdout.match(/^Final report: (.+)$/m)[1]);
    assert.match(report, new RegExp(`^- ${id} Add ${id}: set aside, .*Its work is kept at refs/riff/set-aside/${id}`, 'm'), `${row}: ${report}`);

    // 4. The restore puts the work back: staged, unstaged and untracked each as they were.
    riff(root, 'wave', 'restore', id);
    assert.deepEqual(status(root, spec.mine), before.status, `${row}: status after the restore`);
    if (spec.sameTree) assert.equal(git(root, 'write-tree'), before.tree, `${row}: staged tree after the restore`);
    spec.after?.(root);

    if (spec.ownerPath) {
      // The owner's path: residual risk, commit, completion with accepted risks on the validation of the stop.
      riff(root, 'wave', 'risk', id, '--kind', 'edge-case', '--severity', 'HIGH', '--summary', HIGH.title, '--note', 'The owner accepts it for the fixture');
      commitAll(root, `Deliver ${id} as accepted`);
      riff(root, 'wave', 'complete', id, '--commit', 'HEAD', '--accept-risks', '--reason', 'The owner accepts the open finding for this fixture');
      assert.deepEqual([phaseOf(root, id).status, phaseOf(root, id).acceptance.source], ['completed', 'owner'], row);
    }
  }
});

// Each refusal changes nothing and names the file: a file the restore would write differs at HEAD from the commit of
// the stop, has local changes, or exists untracked.
test('riff wave restore refuses, names the file and changes nothing when a file it would write changed since the stop', () => {
  const root = project({ owns: { p01: ['src'] }, files: { 'src/base.txt': 'base\n' } });
  riff(root, 'wave', 'activate', 'p01');
  stage(root, 'src/base.txt', 'base staged by p01\n');
  stage(root, 'src/p01.txt', 'p01\n');
  put(root, 'src/scratch.txt', 'p01 scratch\n');
  riff(root, ...blockCommand('p01', 'block', 'third-party-verification'));
  assert.deepEqual(status(root), []);
  const refused = cli(root, {}, 'wave', 'restore', 'p02');
  assert.notEqual(refused.status, 0);
  assert.match(refused.text, /p02 is ready/);
  const CASES = [
    ['local changes', () => put(root, 'src/base.txt', 'edited by hand\n'), 'src/base.txt', /src\/base\.txt has local changes/, () => git(root, 'checkout', '--', 'src/base.txt')],
    ['exists untracked', () => put(root, 'src/scratch.txt', 'another scratch\n'), 'src/scratch.txt', /src\/scratch\.txt exists untracked/, () => rmSync(path.join(root, 'src/scratch.txt'))],
    ['differs at HEAD', () => { stage(root, 'src/base.txt', 'base changed on HEAD\n'); commitAll(root, 'Owner change'); }, 'src/base.txt', /src\/base\.txt differs at HEAD from the commit of the stop/, () => {}],
  ];
  for (const [label, change, file, pattern, undo] of CASES) {
    change();
    const before = { status: status(root), tree: git(root, 'write-tree'), text: read(root, file) };
    const result = cli(root, {}, 'wave', 'restore', 'p01');
    assert.notEqual(result.status, 0, `${label}: ${result.text}`);
    assert.match(result.text, pattern, label);
    assert.deepEqual([status(root), git(root, 'write-tree'), read(root, file)], [before.status, before.tree, before.text], label);
    assert.equal(phaseOf(root, 'p01').keptWork.restored ?? null, null, label);
    undo();
  }
});

test('a phase activated before the checkout was recorded keeps its untracked files in place and names them', () => {
  const root = project({ owns: { p01: ['src'] } });
  riff(root, 'wave', 'activate', 'p01');
  // State written by an earlier version: no record of the checkout at activation.
  const file = path.join(root, '.riff-data/state.json');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  delete saved.phases.find((item) => item.id === 'p01').checkoutAtStart;
  writeFileSync(file, JSON.stringify(saved, null, 2));
  stage(root, 'src/p01.txt', 'p01\n');
  put(root, 'src/draft.txt', 'maybe the phase\'s\n');
  const output = riff(root, ...blockCommand('p01', 'block', 'third-party-verification'));
  assert.deepEqual(status(root), ['?? src/draft.txt']);
  assert.equal(read(root, 'src/draft.txt'), 'maybe the phase\'s\n');
  assert.match(output, /left untracked.*: src\/draft\.txt/i);
  assert.match(output, /Without that record, .*check src\/p01\.txt in the kept commit/);
  assert.ok(!existsSync(path.join(root, 'src/p01.txt')));
});
