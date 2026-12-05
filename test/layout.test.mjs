import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readRoadmap } from '../riff/lib/roadmap.mjs';

const REPOSITORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RIFF = path.join(REPOSITORY, 'riff');
const LIB = path.join(RIFF, 'lib');
const CLI = path.join(RIFF, 'bin', 'riff.mjs');
const HELP = readFileSync(new URL('./fixtures/help.txt', import.meta.url));
const roots = [];

function temporary(prefix) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  roots.push(root);
  return root;
}

// Every file under a folder, relative to it, with its size: enough to see a file appear, vanish or change.
function snapshot(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)) + (entry.isFile() ? ` ${readFileSync(path.join(entry.parentPath, entry.name)).length}` : '/'))
    .sort();
}

function modules(dir) {
  return readdirSync(dir, { recursive: true }).filter((file) => file.endsWith('.mjs') && !file.endsWith('.d.mts')).sort();
}

const layout = {
  commands: ['dashboard', 'delivery', 'discovery', 'doctor', 'finish', 'guardrails', 'help', 'hook', 'improve', 'incident', 'init', 'lesson', 'model-advice', 'next', 'observations', 'promote', 'report', 'resync', 'review', 'state', 'status', 'wave'],
  wave: ['activate', 'await', 'block', 'checkpoint', 'complete', 'context', 'decision', 'park', 'resume', 'retry', 'review', 'risk', 'select', 'sync', 'validate'],
  hooks: ['git-commit-msg', 'git-pre-commit', 'post-tool', 'pre-compact', 'pre-tool', 'session-end', 'session-start', 'stop'],
  doctor: ['configuration', 'dashboard', 'executables', 'framework', 'git-hooks', 'guardrails', 'phase-contracts', 'resumable-wave', 'reviewers', 'roadmap', 'state', 'worktrees'],
  core: ['cli', 'config', 'events', 'evidence', 'git', 'lock', 'paths', 'state'],
  review: ['artifact', 'chain', 'output', 'prompt', 'rounds', 'run'],
  'review/runners': ['claude', 'codex', 'opencode'],
  'review/targets': ['delivery', 'discovery', 'phase', 'quick'],
  'hosts/agents': ['claude'],
  'hosts/doctor': ['claude', 'codex'],
  'hosts/hooks': ['claude', 'codex'],
  'hosts/install': ['claude', 'codex'],
  install: ['git-hooks', 'links', 'migrate', 'preflight', 'registry', 'sync'],
};

// The fixture holds the help text of the split. A command or wave subcommand file added later carries its
// own usage lines (architecture rule 4), so the comparison removes the lines of the files the split didn't have.
async function addedUsageLines() {
  const lines = [];
  for (const [folder, known] of [['commands', layout.commands], ['wave', layout.wave]]) {
    for (const name of readdirSync(path.join(LIB, folder)).filter((file) => file.endsWith('.mjs')).map((file) => file.slice(0, -4)).sort()) {
      if (known.includes(name)) continue;
      const { usage } = await import(pathToFileURL(path.join(LIB, folder, `${name}.mjs`)).href);
      lines.push(...(Array.isArray(usage) ? usage : Object.values(usage ?? {}).flat()));
    }
  }
  return lines;
}

function withoutLines(help, lines) {
  return lines.reduce((text, line) => text.replace(`  ${line}\n`, ''), help);
}

test.after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

test('the CLI is split into the named folders and the entry point only parses and dispatches', () => {
  for (const [folder, names] of Object.entries(layout)) {
    for (const name of names) assert.ok(existsSync(path.join(LIB, folder, `${name}.mjs`)), `riff/lib/${folder}/${name}.mjs is missing`);
  }
  for (const name of ['gates', 'roadmap', 'safety']) assert.ok(existsSync(path.join(LIB, `${name}.mjs`)), `riff/lib/${name}.mjs is missing`);
  for (const retired of ['review-bridge.mjs', 'claude-agents.mjs']) assert.equal(existsSync(path.join(LIB, retired)), false, `riff/lib/${retired} should have moved`);
  const bin = readFileSync(CLI, 'utf8');
  assert.ok(bin.split('\n').length < 200, `riff/bin/riff.mjs has ${bin.split('\n').length} lines`);
  assert.doesNotMatch(bin, /^(?:export )?(?:async )?function /m, 'riff/bin/riff.mjs defines no command of its own');
});

test('a command file added to a copied tree runs and its usage line appears in the help', async () => {
  const copy = temporary('riff-layout-copy-');
  const riff = path.join(copy, 'riff');
  mkdirSync(riff);
  cpSync(path.join(RIFF, 'bin'), path.join(riff, 'bin'), { recursive: true });
  cpSync(LIB, path.join(riff, 'lib'), { recursive: true });
  for (const entry of readdirSync(RIFF)) if (!['bin', 'lib'].includes(entry)) symlinkSync(path.join(RIFF, entry), path.join(riff, entry));
  symlinkSync(path.join(REPOSITORY, 'node_modules'), path.join(copy, 'node_modules'));
  writeFileSync(path.join(riff, 'lib', 'commands', 'hello.mjs'), [
    "export const usage = ['riff hello <name>'];",
    'export function main(tokens) { process.stdout.write(`hello ${tokens.join(\' \')}\\n`); }',
    '',
  ].join('\n'));
  const cli = path.join(riff, 'bin', 'riff.mjs');
  assert.equal(execFileSync(process.execPath, [cli, 'hello', 'layout'], { cwd: copy, encoding: 'utf8' }), 'hello layout\n');
  const help = execFileSync(process.execPath, [cli, '--help'], { cwd: copy, encoding: 'utf8' });
  const usage = help.slice(help.indexOf('Usage:\n'), help.indexOf('Wave state examples:\n'));
  assert.match(usage, /\n {2}riff hello <name>\n/, 'a new command lands in the usage section');
  assert.ok(usage.indexOf('  riff hello <name>\n') > usage.indexOf('  riff wave ['), 'after the commands of the fixed order');
  assert.equal(withoutLines(help, ['riff hello <name>', ...await addedUsageLines()]), HELP.toString('utf8'));
});

test('importing every module under riff/lib prints nothing, exits nothing and writes nothing', () => {
  const sandbox = temporary('riff-layout-import-');
  const home = path.join(sandbox, 'home');
  const cwd = path.join(sandbox, 'cwd');
  mkdirSync(home);
  mkdirSync(cwd);
  execFileSync('git', ['init', '-q'], { cwd });
  const files = modules(LIB);
  const before = snapshot(sandbox);
  const riffStatus = () => execFileSync('git', ['status', '--porcelain', '--ignored', '--', 'riff'], { cwd: REPOSITORY, encoding: 'utf8' });
  const repositoryBefore = riffStatus();
  const script = `for (const file of ${JSON.stringify(files.map((file) => pathToFileURL(path.join(LIB, file)).href))}) await import(file);\nprocess.stdout.write('imported ${files.length}\\n');\n`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: path.join(home, '.codex') } });
  assert.equal(result.stderr, '');
  assert.equal(result.status, 0);
  assert.equal(result.stdout, `imported ${files.length}\n`);
  assert.ok(files.length > 90, `only ${files.length} modules found`);
  assert.deepEqual(snapshot(sandbox), before);
  assert.equal(riffStatus(), repositoryBefore);
});

test('help output is byte-identical to the saved fixture', async () => {
  const root = temporary('riff-layout-help-');
  const added = await addedUsageLines();
  for (const args of [[], ['--help'], ['-h'], ['help']]) {
    assert.equal(withoutLines(execFileSync(process.execPath, [CLI, ...args], { cwd: root, encoding: 'utf8' }), added), HELP.toString('utf8'), `riff ${args.join(' ')}`);
  }
});

test('the roadmap returns the phases as written, unknown fields included', () => {
  const canonical = temporary('riff-layout-roadmap-');
  writeFileSync(path.join(canonical, 'ROADMAP.yaml'), [
    'version: 1',
    'project: { name: Layout }',
    'phases:',
    '  - id: a',
    '    title: Phase a',
    '    outcome: Visible result',
    '    priority: high',
    '    experiment: { arm: b, share: 0.5 }',
    '',
  ].join('\n'));
  const roadmap = readRoadmap(canonical);
  assert.equal(roadmap.phases[0].priority, 'P1');
  assert.equal('experiment' in roadmap.phases[0], false);
  assert.deepEqual(roadmap.rawPhases, [{ id: 'a', title: 'Phase a', outcome: 'Visible result', priority: 'high', experiment: { arm: 'b', share: 0.5 } }]);

  const legacy = temporary('riff-layout-roadmap-legacy-');
  writeFileSync(path.join(legacy, 'ROADMAP.yaml'), 'phase-1:\n  title: First\n  outcome: Visible result\n  owner_note: keep me\n');
  assert.deepEqual(readRoadmap(legacy).rawPhases, [{ id: '1', title: 'First', outcome: 'Visible result', owner_note: 'keep me' }]);
});
