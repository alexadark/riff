import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { CLI, fixture, roots } from './helpers/cli.mjs';
import { readRoadmap } from '../riff/lib/roadmap.mjs';
import { classifyVerifyLine } from '../riff/lib/verify-commands.mjs';

test.after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

const write = (root, file, text) => {
  const target = path.join(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, typeof text === 'string' ? text : JSON.stringify(text, null, 2));
};
const read = (root, file) => readFileSync(path.join(root, file), 'utf8');
const state = (root) => JSON.parse(read(root, '.riff-data/state.json'));
const git = (root, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
// The test runner marks its children with NODE_TEST_CONTEXT; a verify line running `node --test` must not inherit it.
const { NODE_TEST_CONTEXT, ...ENV } = process.env;
function riff(root, ...args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd: root, encoding: 'utf8', env: { ...ENV, HOME: path.join(root, '.home'), CODEX_HOME: path.join(root, '.home', '.codex'), RIFF_IDEAS_FILE: path.join(root, '.home', 'ideas.ndjson') } });
  return { status: result.status, text: `${result.stdout}${result.stderr}` };
}
const ok = (root, ...args) => { const result = riff(root, ...args); assert.equal(result.status, 0, result.text); return result.text; };
const refused = (root, pattern, ...args) => { const result = riff(root, ...args); assert.notEqual(result.status, 0, result.text); assert.match(result.text, pattern); return result.text; };

// The proving test of the fixture phase fails until src/feature.mjs exists; the argument check passes only
// when its quoted argument arrives as one word.
const PROVING = "import assert from 'node:assert/strict';\nimport test from 'node:test';\ntest('feature', async () => { const { feature } = await import('../src/feature.mjs'); assert.equal(feature(), 2); });\n";
const ARGS = "process.exit(process.argv[2] === 'two words' && process.argv.length === 3 ? 0 : 1);\n";

function project(verify, { roadmap, files = {} } = {}) {
  const root = fixture();
  write(root, '.gitignore', '.riff-cli\n.riff-data/\n.riff-codex\n.riff-codex-state\n.agents/\n.claude/\n.codex/\n.home/\n.uxtest/\n');
  write(root, 'ROADMAP.yaml', roadmap ?? { version: 1, project: { name: 'Fixture' }, phases: [{ id: 'a', title: 'a', outcome: 'Visible result', priority: 'P2', depends_on: [], done_when: ['It works.'], verify }] });
  write(root, 'tools/args.mjs', ARGS);
  write(root, 'src/app.mjs', 'export const app = 1;\n');
  for (const [file, text] of Object.entries(files)) write(root, file, text);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'Baseline');
  ok(root, 'init', '--project-root', root, '--non-interactive');
  ok(root, 'wave', 'sync');
  return root;
}
const RUN = ['wave', 'validate', 'a', '--run', '--paths', '["src","test"]'];

test('a verify line is a command only when its first word resolves; quotes are honored and shell syntax is not run', () => {
  const root = fixture();
  write(root, 'tools/check.sh', '#!/bin/sh\nexit 0\n');
  chmodSync(path.join(root, 'tools/check.sh'), 0o755);
  write(root, 'tools/plain.txt', 'not executable');
  const cases = [
    ['node --test "test/a b.test.mjs"', ['node', '--test', 'test/a b.test.mjs']],
    ["node -e 'process.exit(0)' --", ['node', '-e', 'process.exit(0)', '--']],
    ['node tools/args.mjs two\\ words', ['node', 'tools/args.mjs', 'two words']],
    ['`node --version`', ['node', '--version']],
    ['tools/check.sh --quick', ['tools/check.sh', '--quick']],
    ['./tools/check.sh', ['./tools/check.sh']],
    ['npm test | tee out.txt', null],
    ['node --test test/*.test.mjs', null],
    ['node -e "$HOME"', null],
    ['node "unclosed', null],
    ['A functional review by another agent.', null],
    ['Node --version', null],
    ['tools/plain.txt', null],
    ['make sure the page loads in a browser.', null],
    ['no-such-tool-anywhere --flag', null],
  ];
  for (const [line, argv] of cases) {
    const result = classifyVerifyLine(root, line);
    assert.deepEqual(result.argv, argv, `${line}: ${result.reason ?? ''}`);
    if (!argv) assert.ok(result.reason, `${line} carries a reason`);
  }
});

test('validation refuses a verify line never seen failing; after the red run and the code, the same line passes', () => {
  const verify = ['node --test test/feature.test.mjs', 'node tools/args.mjs "two words"', 'A functional review by another agent.'];
  const root = project(verify);
  ok(root, 'wave', 'activate', 'a');
  write(root, 'test/feature.test.mjs', PROVING);
  git(root, 'add', 'test');
  // Without a red run, no command line of the frozen contract has been seen failing.
  refused(root, /never seen failing.*node --test test\/feature\.test\.mjs.*--expect-red/s, ...RUN);

  const red = ok(root, 'wave', 'validate', 'a', '--expect-red');
  assert.match(red, /Seen failing: node --test test\/feature\.test\.mjs/);
  assert.match(red, /Passes before the work.*tools\/args\.mjs/);
  assert.match(red, /Not a command.*functional review/);
  const record = state(root).phases[0].expectRed;
  assert.deepEqual(record.red, ['node --test test/feature.test.mjs']);

  write(root, 'src/feature.mjs', 'export const feature = () => 2;\n');
  git(root, 'add', 'src');
  // The argument check passed before the work, so it needs a recorded reason.
  const text = refused(root, /never seen failing.*tools\/args\.mjs.*--already-green/s, ...RUN);
  assert.doesNotMatch(text, /never seen failing[^\n]*feature\.test/);
  refused(root, /--already-green needs a reason/, ...RUN, '--already-green');
  const passed = ok(root, ...RUN, '--already-green', 'guards the argument splitter, which this phase must not break');
  assert.match(passed, /Verify node --test test\/feature\.test\.mjs: pass/);
  assert.match(passed, /Verify node tools\/args\.mjs "two words": pass/);
  assert.match(passed, /for the agent.*functional review/);
  const validation = state(root).phases[0].validation;
  assert.equal(validation.status, 'pass');
  assert.deepEqual(validation.verify.map((entry) => [entry.status, entry.proof ?? null]), [['pass', 'seen-red'], ['pass', 'already-green'], ['agent', null]]);
  assert.equal(validation.alreadyGreen.reason, 'guards the argument splitter, which this phase must not break');
  assert.deepEqual(validation.alreadyGreen.lines, ['node tools/args.mjs "two words"']);
  // A rerun repeats the same contract run, reason included.
  ok(root, 'wave', 'validate', 'a', '--rerun');
  assert.equal(state(root).phases[0].validation.status, 'pass');

  // A failing verify line fails the validation and is reported apart from the others.
  write(root, 'src/feature.mjs', 'export const feature = () => 3;\n');
  git(root, 'add', 'src');
  const failed = refused(root, /Verify node --test test\/feature\.test\.mjs: fail/, ...RUN, '--already-green', 'same reason');
  assert.match(failed, /Verify node tools\/args\.mjs "two words": pass/);
  assert.equal(state(root).phases[0].validation.status, 'fail');
});

test('a verify line equal to a recorded guardrail needs no red run, and each line keeps the validation time limit', () => {
  const files = {
    'tools/lint.mjs': 'process.exit(0);\n',
    'tools/slow.mjs': 'setInterval(() => {}, 1000);\n',
    'guardrails.json': { version: 1, guardrails: [{ name: 'lint', command: ['npm', 'run', 'lint'] }, { name: 'own', command: ['node', 'tools/lint.mjs'] }] },
    'package.json': { name: 'fixture', private: true, type: 'module', scripts: { lint: 'node tools/lint.mjs' } },
  };
  const root = project(['node tools/lint.mjs', 'node tools/slow.mjs'], { files });
  ok(root, 'wave', 'activate', 'a');
  write(root, 'src/app.mjs', 'export const app = 2;\n');
  git(root, 'add', 'src');
  const text = refused(root, /never seen failing/, ...RUN);
  assert.doesNotMatch(text, /never seen failing[^\n]*lint\.mjs/);
  const slow = refused(root, /Verify node tools\/slow\.mjs: timeout/, ...RUN, '--timeout-seconds', '1', '--already-green', 'stand-in for a long suite');
  assert.match(slow, /1 s/);
  const validation = state(root).phases[0].validation;
  assert.equal(validation.verify[0].proof, 'guardrail');
  // The guardrail equal to a verify line runs once, as that line; the other guardrail still runs beside it.
  assert.deepEqual(validation.guardrails.map((entry) => entry.name), ['lint']);

  // The legacy form keeps working for a phase without a red run.
  ok(root, 'wave', 'validate', 'a', '--run', '--command', '["node","-e","0"]', '--paths', '["src"]');
  assert.equal(state(root).phases[0].validation.status, 'pass');
});

test('doctor counts the verify lines left to the agent, and a blocking edge with a colon stays a sentence', () => {
  const roadmap = [
    'version: 1',
    'project:',
    '  name: Fixture',
    'phases:',
    '  - id: a',
    '    title: a',
    '    outcome: Visible result',
    '    priority: P2',
    '    depends_on: []',
    '    blocking_edges:',
    '      - waits for: the provider',
    '      - plain edge',
    '    verify:',
    '      - node --version',
    '      - A functional review by another agent.',
    '      - Open the page and check the title.',
    '',
  ].join('\n');
  const root = project(null, { roadmap });
  assert.deepEqual(state(root).phases[0].blocking_edges, ['waits for: the provider', 'plain edge']);
  assert.deepEqual(readRoadmap(root).rawPhases[0].blocking_edges, ['waits for: the provider', 'plain edge']);
  // A second sync with the phase active keeps the same plan.
  ok(root, 'wave', 'activate', 'a');
  ok(root, 'wave', 'sync');
  assert.match(riff(root, 'doctor').text, /verify lines: 2 of 3 .*not commands.*a/);
});
