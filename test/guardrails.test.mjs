import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { findingsOf, runGuardrail } from '../riff/lib/guardrails.mjs';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'riff', 'bin', 'riff.mjs');
const roots = [];
test.after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

const write = (root, file, value) => {
  const target = path.join(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
};
const read = (root, file) => readFileSync(path.join(root, file), 'utf8');
const state = (root) => JSON.parse(read(root, '.riff-data/state.json'));
const git = (root, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
function riff(root, ...args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, HOME: path.join(root, '.home'), CODEX_HOME: path.join(root, '.home', '.codex'), RIFF_IDEAS_FILE: path.join(root, '.home', 'ideas.ndjson') } });
  return { status: result.status, text: `${result.stdout}${result.stderr}` };
}
function ok(root, ...args) {
  const result = riff(root, ...args);
  assert.equal(result.status, 0, result.text);
  return result.text;
}
function refused(root, pattern, ...args) {
  const result = riff(root, ...args);
  assert.notEqual(result.status, 0, `expected a refusal: ${result.text}`);
  assert.match(result.text, pattern);
  return result.text;
}

// Two tiny checks the fixture project already has: a linter that flags `var` and a type checker that flags `as any`.
const LINT = "import { readdirSync, readFileSync } from 'node:fs';\nlet bad = 0;\nfor (const file of readdirSync('src')) readFileSync(`src/${file}`, 'utf8').split('\\n').forEach((line, i) => { if (/\\bvar\\b/.test(line)) { bad++; console.log(`src/${file}:${i + 1}:1 error no-var`); } });\nprocess.exit(bad ? 1 : 0);\n";
const TYPES = "import { readdirSync, readFileSync } from 'node:fs';\nlet bad = 0;\nfor (const file of readdirSync('src')) readFileSync(`src/${file}`, 'utf8').split('\\n').forEach((line, i) => { if (line.includes('as any')) { bad++; console.log(`src/${file}(${i + 1},5): error TS2322: any is not assignable in ${file}`); } });\nprocess.exit(bad ? 1 : 0);\n";
const SCRIPTS = {
  lint: 'node tools/lint.mjs',
  'lint:fix': 'node tools/lint.mjs --fix',
  typecheck: 'node tools/types.mjs',
  build: 'node -e 0',
  test: 'echo "Error: no test specified" && exit 1',
};
const VALIDATE = ['wave', 'validate', 'a', '--run', '--command', '["node","-e","0"]', '--paths', '["src","guardrails.json"]'];

function fixture({ src = { 'src/app.mjs': 'export const app = 1;\n' }, scripts = SCRIPTS, init = true } = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'riff-guardrails-')));
  roots.push(root);
  git(root, 'init', '-q');
  write(root, '.gitignore', '.riff-cli\n.riff-data/\n.agents/\n.claude/\n.codex/\n.home/\n.uxtest/\n');
  write(root, 'ROADMAP.yaml', { version: 1, project: { name: 'Fixture' }, phases: [{ id: 'a', title: 'a', outcome: 'Visible result', priority: 'P2', depends_on: [] }] });
  write(root, 'package.json', { name: 'fixture', private: true, type: 'module', scripts });
  write(root, 'tools/lint.mjs', LINT);
  write(root, 'tools/types.mjs', TYPES);
  for (const [file, text] of Object.entries(src)) write(root, file, text);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'Baseline');
  if (init) { ok(root, 'init', '--project-root', root, '--non-interactive'); ok(root, 'wave', 'sync'); }
  return root;
}
const recorded = (root) => JSON.parse(read(root, 'guardrails.json'));
const byName = (validation) => Object.fromEntries((validation.guardrails ?? []).map((entry) => [entry.name, entry]));

test('detection keeps the commands a project already has, invents none, and the user list wins', () => {
  const root = fixture({ init: false });
  write(root, '.github/workflows/ci.yml', 'name: ci\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: npm ci\n      - run: node --test test\n      - run: npm run build && npm run deploy\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'CI');
  const detected = JSON.parse(ok(root, 'guardrails', 'detect', '--json'));
  assert.deepEqual(detected.map((entry) => [entry.name, entry.command]), [
    ['lint', ['npm', 'run', 'lint']],
    ['types', ['npm', 'run', 'typecheck']],
    ['test', ['node', '--test', 'test']],
  ]);
  assert.match(detected.find((entry) => entry.name === 'test').source, /\.github\/workflows\/ci\.yml/);
  // Fix scripts, builds and npm's placeholder test are not guardrails; nothing is added for a tool the project lacks.
  assert.doesNotMatch(JSON.stringify(detected), /lint:fix|build|deploy|tsc|eslint/);

  write(root, 'mine.json', { guardrails: [{ name: 'lint', command: ['node', 'tools/lint.mjs'], timeoutSeconds: 30 }] });
  ok(root, 'guardrails', 'record', '--file', 'mine.json');
  assert.deepEqual(recorded(root).guardrails.map((entry) => [entry.name, entry.command, entry.source]), [['lint', ['node', 'tools/lint.mjs'], 'user']]);
  // Recording again without a list keeps the user's choice instead of the detected one.
  const again = ok(root, 'guardrails', 'record');
  assert.match(again, /user/);
  assert.deepEqual(recorded(root).guardrails.map((entry) => entry.name), ['lint']);
  refused(root, /command must be/, 'guardrails', 'record', '--file', (write(root, 'bad.json', { guardrails: [{ name: 'x', command: 'npm run x' }] }), 'bad.json'));
});

test('a validation whose own command passes is refused when the type check fails, each guardrail reported apart', () => {
  const root = fixture();
  ok(root, 'guardrails', 'record');
  assert.deepEqual(recorded(root).guardrails.map((entry) => entry.name), ['lint', 'types']);
  git(root, 'add', 'guardrails.json');
  git(root, 'commit', '-qm', 'Record guardrails', '--no-verify');
  ok(root, 'wave', 'activate', 'a');
  write(root, 'src/app.mjs', 'export const app = 1 as any;\n');
  git(root, 'add', 'src');
  // The agent picks a command that passes; the project's own type check still runs.
  riff(root, ...VALIDATE);
  const failed = state(root).phases[0].validation;
  assert.equal(failed.status, 'fail');
  assert.equal(failed.exitCode, 0);
  const results = byName(failed);
  assert.equal(results.lint.status, 'pass');
  assert.equal(results.types.status, 'fail');
  assert.match(results.types.newFindings.join('\n'), /TS2322/);
  assert.match(failed.summary, /types/);
  assert.match(read(root, failed.verification.path), /Guardrail types/);
  assert.match(ok(root, 'wave', 'context', 'a'), /Guardrail types: fail/);

  write(root, 'src/app.mjs', 'export const app = 1;\n');
  git(root, 'add', 'src');
  ok(root, ...VALIDATE);
  const passed = state(root).phases[0].validation;
  assert.equal(passed.status, 'pass');
  assert.deepEqual(Object.values(byName(passed)).map((entry) => entry.status), ['pass', 'pass']);
  // The candidate cannot drop a guardrail the base commit records.
  write(root, 'guardrails.json', { version: 1, guardrails: [] });
  write(root, 'src/app.mjs', 'export const app = 1 as any;\n');
  git(root, 'add', 'src', 'guardrails.json');
  riff(root, ...VALIDATE);
  assert.equal(byName(state(root).phases[0].validation).types.status, 'fail');
  // Emptying the script behind a pinned command is shown in the receipt the reviewer reads.
  write(root, 'package.json', { name: 'fixture', private: true, type: 'module', scripts: { ...SCRIPTS, typecheck: 'node -e 0' } });
  git(root, 'add', 'package.json');
  riff(root, ...VALIDATE.slice(0, -1), '["src","guardrails.json","package.json"]');
  const weakened = byName(state(root).phases[0].validation).types;
  assert.deepEqual(weakened.scriptChanged, { name: 'typecheck', before: 'node tools/types.mjs', after: 'node -e 0' });
  assert.match(ok(root, 'wave', 'context', 'a'), /package script changed/);
});

test('a guardrail already red when recorded fails only on a new finding and keeps showing the old ones', () => {
  const root = fixture({ src: { 'src/old.mjs': 'var legacy = 1;\nexport { legacy };\n', 'src/app.mjs': 'export const app = 1;\n' } });
  const text = ok(root, 'guardrails', 'record');
  assert.match(text, /lint.*already red.*1 finding/s);
  const lint = recorded(root).guardrails.find((entry) => entry.name === 'lint');
  assert.equal(lint.baseline.status, 'red');
  assert.match(lint.baseline.findings.join('\n'), /src\/old\.mjs.*no-var/);
  git(root, 'add', 'guardrails.json');
  git(root, 'commit', '-qm', 'Record guardrails', '--no-verify');
  ok(root, 'wave', 'activate', 'a');
  // A line added above the old finding moves it; it is still the same finding.
  write(root, 'src/old.mjs', '// moved\nvar legacy = 1;\nexport { legacy };\n');
  git(root, 'add', 'src');
  ok(root, ...VALIDATE);
  const known = byName(state(root).phases[0].validation).lint;
  assert.equal(known.status, 'known');
  assert.match(known.knownFindings.join('\n'), /old\.mjs/);
  assert.match(ok(root, 'wave', 'context', 'a'), /Guardrail lint: known.*old\.mjs/s);

  write(root, 'src/app.mjs', 'var app = 1;\nexport { app };\n');
  git(root, 'add', 'src');
  riff(root, ...VALIDATE);
  const fresh = state(root).phases[0].validation;
  assert.equal(fresh.status, 'fail');
  assert.deepEqual(byName(fresh).lint.newFindings.map((line) => /app\.mjs/.test(line)), [true]);
  // CI uses the same rule.
  refused(root, /lint: fail/, 'guardrails', 'run');
  write(root, 'src/app.mjs', 'export const app = 1;\n');
  write(root, 'src/old.mjs', 'export const legacy = 1;\n');
  git(root, 'add', 'src');
  const cleared = ok(root, 'guardrails', 'run');
  assert.match(cleared, /lint: pass.*no longer/s);

  // Findings are compared as counted lines under their file, without the summary and wrapper lines that move.
  const eslint = (count, extra = '') => `\n${root}/src/c.js\n${'  1:1  error  Unexpected console statement  no-console\n'.repeat(count)}${extra}\n✖ ${count} problem${count > 1 ? 's' : ''} (${count} error${count > 1 ? 's' : ''}, 0 warnings)\nnpm error code 1\n`;
  const baseline = (text) => ({ status: 'red', exitCode: 1, findings: findingsOf(text, root) });
  const replay = (text, entryBaseline, code = 1) => runGuardrail(root, { name: 'lint', command: ['node', '-e', `process.stdout.write(${JSON.stringify(text)}); process.exit(${code})`], baseline: entryBaseline }, 20);
  assert.equal(replay(eslint(1), baseline(eslint(2))).status, 'known');
  assert.equal(replay(eslint(2, '2025-11-25T10:11:12.345Z run\n'), baseline(eslint(2, '2026-01-02T03:04:05.678Z run\n'))).status, 'known');
  const third = replay(eslint(3), baseline(eslint(2)));
  assert.equal(third.status, 'fail');
  assert.match(third.newFindings.join('\n'), /c\.js.*no-console/);
  // A crash that prints no finding is not the known red state.
  assert.equal(replay('Killed\n', baseline(eslint(2)), 137).status, 'fail');
  // Every finding counts, however many the baseline holds.
  const many = Array.from({ length: 250 }, (_, i) => `src/f${i}.js:1:1 error bad-${i}`).join('\n');
  assert.equal(replay(`${many}\nsrc/z.js:1:1 error brand-new`, baseline(many)).status, 'fail');
  // A file with a long extension keeps its identity: fixing a finding in one file while adding it in another is new.
  const svelte = (file) => `\n${root}/src/${file}\n  3:1  error  Unexpected var  no-var\n`;
  assert.equal(replay(svelte('New.svelte'), baseline(svelte('Old.svelte'))).status, 'fail');
  // A sentence that ends with a file name is not a file header.
  assert.deepEqual(findingsOf('Checked every file in src/App.svelte\n  3:1  error  Unexpected var  no-var\n'), ['#:# error Unexpected var no-var']);
});

test('a phase command equal to a guardrail already red keeps that guardrail\'s known findings', () => {
  const root = fixture({ src: { 'src/old.mjs': 'var legacy = 1;\nexport { legacy };\n', 'src/app.mjs': 'export const app = 1;\n' } });
  ok(root, 'guardrails', 'record');
  git(root, 'add', 'guardrails.json');
  git(root, 'commit', '-qm', 'Record guardrails', '--no-verify');
  ok(root, 'wave', 'activate', 'a');
  const LINT_RUN = [...VALIDATE.slice(0, 4), '--command', '["npm","run","lint"]', '--paths', '["src"]'];
  write(root, 'src/app.mjs', 'export const app = 2;\n');
  git(root, 'add', 'src');
  ok(root, ...LINT_RUN);
  const known = state(root).phases[0].validation;
  assert.equal(known.status, 'pass');
  assert.equal(byName(known).lint.status, 'known');
  assert.match(byName(known).lint.knownFindings.join('\n'), /old\.mjs/);
  write(root, 'src/app.mjs', 'var app = 2;\nexport { app };\n');
  git(root, 'add', 'src');
  riff(root, ...LINT_RUN);
  const fresh = state(root).phases[0].validation;
  assert.equal(fresh.status, 'fail');
  assert.match(byName(fresh).lint.newFindings.join('\n'), /app\.mjs/);
  // A guardrail entry added by the candidate gives no tolerance: the phase command still fails on the old finding.
  write(root, 'src/app.mjs', 'export const app = 3;\n');
  const list = recorded(root);
  const lint = list.guardrails.find((entry) => entry.name === 'lint');
  write(root, 'guardrails.json', { ...list, guardrails: [...list.guardrails, { ...lint, name: 'lint-direct', command: ['node', 'tools/lint.mjs'] }] });
  git(root, 'add', 'src', 'guardrails.json');
  riff(root, ...VALIDATE.slice(0, 4), '--command', '["node","tools/lint.mjs"]', '--paths', '["src","guardrails.json"]');
  const added = state(root).phases[0].validation;
  assert.equal(added.status, 'fail');
});

test('a guardrail red when recorded without a readable finding is recorded as unreadable and never passes red', () => {
  const root = fixture({ scripts: {} });
  write(root, 'tools/quiet.mjs', 'process.exit(1);\n');
  write(root, 'list.json', { guardrails: [{ name: 'quiet', command: ['node', 'tools/quiet.mjs'] }] });
  assert.match(ok(root, 'guardrails', 'record', '--file', 'list.json'), /quiet.*unreadable/);
  assert.equal(recorded(root).guardrails[0].baseline.status, 'unreadable');
  assert.match(riff(root, 'doctor').text, /unreadable.*quiet/);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'Guardrails', '--no-verify');
  ok(root, 'wave', 'activate', 'a');
  write(root, 'src/app.mjs', 'export const app = 2;\n');
  git(root, 'add', 'src');
  riff(root, ...VALIDATE);
  const quiet = byName(state(root).phases[0].validation).quiet;
  assert.equal(quiet.status, 'fail');
  assert.match(quiet.summary, /unreadable|no readable finding/);
  // An entry recorded before this rule, red with no finding, is read the same way.
  const legacy = runGuardrail(root, { name: 'quiet', command: ['node', 'tools/quiet.mjs'], baseline: { status: 'red', exitCode: 1, findings: [] } }, 20);
  assert.equal(legacy.status, 'fail');
});

test('a missing tool, a time limit and an interactive command each have their own result', () => {
  const root = fixture({ scripts: {} });
  write(root, 'tools/ask.mjs', "process.stdout.write('Overwrite the snapshot? (y/n) ');\nsetInterval(() => {}, 1000);\n");
  write(root, 'tools/slow.mjs', 'setInterval(() => {}, 1000);\n');
  write(root, 'list.json', { guardrails: [
    { name: 'lint', command: ['node', 'tools/lint.mjs'] },
    { name: 'types', command: ['no-such-typechecker-anywhere', '--noEmit'] },
  ] });
  write(root, 'tools/hint.mjs', "console.log('src/a.mjs:1:1 error unknown name');\nconsole.log('Did you mean \\\"foo\\\"?');\nprocess.exit(1);\n");
  write(root, 'list.json', { guardrails: [...JSON.parse(read(root, 'list.json')).guardrails, { name: 'hint', command: ['node', 'tools/hint.mjs'] }] });
  const text = ok(root, 'guardrails', 'record', '--file', 'list.json');
  assert.match(text, /types.*not installed.*not recorded/s);
  // A red check whose last line asks a question is still a red check, not a prompt.
  assert.deepEqual(recorded(root).guardrails.map((entry) => entry.name), ['lint', 'hint']);
  // Hand-edited entries reach validation; each one ends with its own reason.
  write(root, 'guardrails.json', { version: 1, guardrails: [
    { name: 'types', command: ['no-such-typechecker-anywhere'], source: 'user' },
    { name: 'slow', command: ['node', 'tools/slow.mjs'], source: 'user', timeoutSeconds: 1 },
    { name: 'ask', command: ['node', 'tools/ask.mjs'], source: 'user', timeoutSeconds: 1 },
    { name: 'shell', command: ['sh', '-c', 'echo "sh: eslint: command not found" >&2; exit 127'], source: 'user' },
  ] });
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'Guardrails', '--no-verify');
  ok(root, 'wave', 'activate', 'a');
  write(root, 'src/app.mjs', 'export const app = 2;\n');
  git(root, 'add', 'src');
  riff(root, ...VALIDATE);
  const validation = state(root).phases[0].validation;
  const results = byName(validation);
  assert.equal(validation.status, 'fail');
  assert.equal(results.types.status, 'missing');
  assert.match(results.types.summary, /not installed/);
  assert.equal(results.shell.status, 'missing');
  assert.equal(results.slow.status, 'timeout');
  assert.match(results.slow.summary, /1 s/);
  assert.equal(results.ask.status, 'interactive');
  assert.match(results.ask.summary, /input/);
});

test('a project without guardrails validates as before and doctor says so', () => {
  const root = fixture();
  assert.match(riff(root, 'doctor').text, /guardrails: none recorded/);
  ok(root, 'wave', 'activate', 'a');
  write(root, 'src/app.mjs', 'export const app = 1 as any;\n');
  git(root, 'add', 'src');
  ok(root, ...VALIDATE);
  const validation = state(root).phases[0].validation;
  assert.equal(validation.status, 'pass');
  assert.equal(validation.guardrails, undefined);
  ok(root, 'guardrails', 'record');
  assert.match(riff(root, 'doctor').text, /guardrails: lint, types/);
  // An entry added by hand survives a later detection.
  write(root, 'guardrails.json', { version: 1, guardrails: [...recorded(root).guardrails, { name: 'extra', command: ['node', '-e', '0'] }] });
  ok(root, 'guardrails', 'record');
  assert.deepEqual(recorded(root).guardrails.map((entry) => entry.name), ['lint', 'types', 'extra']);
});
