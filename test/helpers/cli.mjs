import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { noteWrittenArtifact } from '../../riff/lib/review/artifact.mjs';

export const REPOSITORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const CLI = path.join(REPOSITORY, 'riff', 'bin', 'riff.mjs');

export const PLUGIN_ROOT = path.join(REPOSITORY, 'riff');

export const roots = [];

export function fixture() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'riff-codex-test-')));
  roots.push(root);
  execFileSync('git', ['init', '-q'], { cwd: root });
  mkdirSync(path.join(root, '.home'), { recursive: true });
  return root;
}

export function runCli(root, ...args) {
  return execFileSync(process.execPath, [CLI, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, HOME: path.join(root, '.home'), CODEX_HOME: path.join(root, '.home', '.codex'), RIFF_IDEAS_FILE: path.join(root, '.home', 'ideas.ndjson') },
  });
}

export function runCliFailure(root, ...args) {
  try {
    runCli(root, ...args);
  } catch (error) {
    return `${error.stderr ?? ''}${error.stdout ?? ''}`;
  }
  assert.fail(`expected riff-codex ${args.join(' ')} to fail`);
}

export function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function baseState(phases = []) {
  return {
    version: 1,
    project: { name: 'Test', objective: 'Verify coexistence' },
    roadmap: { source: 'ROADMAP.yaml', out_of_scope: [] },
    phases,
    activeWave: null,
    lastCommit: null,
    lastValidation: null,
    reviews: { functional: null, security: null },
    securityFindings: [],
    humanAction: null,
    validationNeeds: [],
    model: null,
    updatedAt: null,
  };
}

// Rebuild the layout a project had before the rename: .riff-codex link and .riff-codex-state directory.
export function preRenameProject(phases = []) {
  const root = fixture();
  runCli(root, 'init', '--project-root', root, '--non-interactive');
  rmSync(path.join(root, '.riff-codex-state'));
  rmSync(path.join(root, '.riff-cli'));
  renameSync(path.join(root, '.riff-data'), path.join(root, '.riff-codex-state'));
  for (const file of ['.codex/hooks.json', '.git/hooks/pre-commit', '.git/hooks/commit-msg', '.riff-codex-state/config.json']) {
    writeFileSync(path.join(root, file), readFileSync(path.join(root, file), 'utf8').replaceAll('.riff-cli/', '.riff-codex/').replaceAll('.riff-data/', '.riff-codex-state/'));
  }
  for (const name of readdirSync(path.join(root, '.agents', 'skills'))) {
    const link = path.join(root, '.agents', 'skills', name);
    const target = readlinkSync(link).replace('.riff-cli/', '.riff-codex/');
    rmSync(link);
    symlinkSync(target, link);
  }
  writeJson(path.join(root, '.riff-codex-state', 'state.json'), baseState(phases));
  return root;
}

export function invokeHook(root, name, input = {}, tool = 'Bash') {
  const result = spawnSync(process.execPath, [CLI, 'hook', name], {
    cwd: root, encoding: 'utf8',
    input: JSON.stringify({ tool_name: tool, tool_input: input }),
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

export function gitCommit(cwd, ...args) {
  return spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', ...args], { cwd, encoding: 'utf8' });
}

export function linkedWorktree(root, name) {
  const worktree = path.join(path.dirname(root), `${path.basename(root)}-${name}`);
  roots.push(worktree);
  execFileSync('git', ['worktree', 'add', '-q', '-b', name, worktree], { cwd: root });
  return realpathSync(worktree);
}

export function claudeHookCommand(root, eventName) {
  const settings = JSON.parse(readFileSync(path.join(root, '.claude', 'settings.local.json'), 'utf8'));
  return settings.hooks[eventName].flatMap((group) => group.hooks).find((hook) => hook.command.includes('riff-codex-hook:')).command;
}

export function lifecycleFixture(scope = 'production') {
  const root = fixture();
  writeFileSync(path.join(root, '.gitignore'), '.riff-codex\n.agents/\n.codex/\n.home/\n');
  writeFileSync(path.join(root, 'README.md'), '# Fixture\n');
  execFileSync('git', ['add', '--', '.gitignore', 'README.md'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture baseline'], { cwd: root });
  runCli(root, 'init', '--project-root', root, '--non-interactive', '--scope', scope);
  return root;
}

export function roadmapFixture(root, phases) {
  writeJson(path.join(root, 'ROADMAP.yaml'), { version: 1, project: { name: 'Fixture' }, phases });
  runCli(root, 'wave', 'sync');
}

export const fixturePhase = (id, priority = 'P2', depends_on = []) => ({ id, title: id, outcome: 'Visible result', priority, depends_on });

export function improvementPass(root, id, proposals = []) {
  const file = path.join(root, '.riff-codex-state', `${id}-improvements.json`);
  writeJson(file, proposals);
  return runCli(root, 'improve', 'record', '--phase', id, '--file', file);
}

// A review artifact as `riff review run` leaves it: the file under the reviews folder and its hash noted
// through the same function, so the record commands accept it unchanged.
export function proofFile(root, type, candidate, status = 'pass') {
  const file = path.join(root, '.riff-codex-state', 'reviews', `${type}-review.json`);
  const runAt = new Date().toISOString();
  writeJson(file, { version: 1, candidate, type, status, summary: 'Fixture review', reviewer: { id: 'fresh-test-reviewer', independent: true }, evidence: ['README.md:1 inspected'], findings: [], reviewedBy: 'riff review run', runAt });
  noteWrittenArtifact(root, file, { type, candidate, runAt });
  return file;
}

export function cleanup() {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
}
