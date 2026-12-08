import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { cleanup, fixture, lifecycleFixture, roots, runCli, writeJson } from './helpers/cli.mjs';

test.after(cleanup);

const SETTINGS = path.join('.claude', 'settings.local.json');
const read = (root) => JSON.parse(readFileSync(path.join(root, SETTINGS), 'utf8'));
const riffCommands = (settings) => Object.values(settings.hooks ?? {}).flat().flatMap((group) => group.hooks).map((hook) => hook.command).filter((command) => command.includes('riff-managed-hook:'));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// A linked worktree the way Orca, Unit12 or a plain `git worktree add` makes one; extra Git options go first.
function addWorktree(root, name, ...options) {
  const worktree = path.join(path.dirname(root), `${path.basename(root)}-${name}`);
  roots.push(worktree);
  git(root, ...options, 'worktree', 'add', '-q', '-b', name, worktree);
  return realpathSync(worktree);
}

test('a new linked worktree gets the main checkout Claude Code settings through post-checkout', () => {
  const root = lifecycleFixture();
  const worktree = addWorktree(root, 'copied');
  assert.equal(readFileSync(path.join(worktree, SETTINGS), 'utf8'), readFileSync(path.join(root, SETTINGS), 'utf8'));
  assert.equal(read(worktree).enabledPlugins['riff@riff'], true);
  assert.doesNotMatch(runCli(root, 'doctor'), /worktree settings/);
});

test('existing worktree settings keep their other keys and gain only the plugins and RIFF hooks', () => {
  const root = lifecycleFixture();
  const worktree = addWorktree(root, 'merged');
  const foreign = { type: 'command', command: 'echo foreign-stop' };
  writeJson(path.join(worktree, SETTINGS), { permissions: { allow: ['Bash(ls)'] }, enabledPlugins: { 'other@market': true }, hooks: { Stop: [{ hooks: [foreign] }] } });
  assert.match(runCli(root, 'doctor'), /worktree settings.*lacks the main checkout's enabled plugins and RIFF hooks/);

  git(worktree, 'checkout', '-q', '-b', 'merged-again');
  const settings = read(worktree);
  assert.deepEqual(settings.permissions, { allow: ['Bash(ls)'] });
  assert.equal(settings.enabledPlugins['other@market'], true);
  assert.equal(settings.enabledPlugins['riff@riff'], true);
  assert.deepEqual(riffCommands(settings).sort(), riffCommands(read(root)).sort());
  assert.ok(settings.hooks.Stop.some((group) => group.hooks.some((hook) => hook.command === foreign.command)));
  assert.equal(settings.extraKnownMarketplaces, undefined, 'only enabledPlugins and RIFF hooks are merged');
  assert.doesNotMatch(runCli(root, 'doctor'), /worktree settings/);

  // A second checkout finds nothing to change and leaves the file as it is.
  const before = readFileSync(path.join(worktree, SETTINGS), 'utf8');
  git(worktree, 'checkout', '-q', 'merged');
  assert.equal(readFileSync(path.join(worktree, SETTINGS), 'utf8'), before);
});

test('a worktree made without hooks is reported by doctor and fixed by its next checkout', () => {
  const root = lifecycleFixture();
  const worktree = addWorktree(root, 'bare', '-c', `core.hooksPath=${path.join(root, '.no-hooks')}`);
  assert.equal(existsSync(path.join(worktree, SETTINGS)), false);
  assert.match(runCli(root, 'doctor'), new RegExp(`worktree settings.*${worktree.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: no \\.claude/settings\\.local\\.json`));
  git(worktree, 'checkout', '-q', '-b', 'bare-fixed');
  assert.equal(read(worktree).enabledPlugins['riff@riff'], true);
});

test('an existing post-checkout hook stays chained and keeps its exit status', () => {
  const root = fixture();
  writeFileSync(path.join(root, '.gitignore'), '.riff-cli\n.agents/\n.codex/\n.home/\n');
  git(root, 'add', '.gitignore');
  git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture baseline');
  const user = path.join(root, '.git', 'hooks', 'post-checkout');
  writeFileSync(user, '#!/bin/sh\necho "$3" >> "$(git rev-parse --show-toplevel)/.user-hook-ran"\nexit 3\n');
  chmodSync(user, 0o755);
  runCli(root, 'init', '--project-root', root, '--non-interactive');
  assert.match(readFileSync(user, 'utf8'), /# RIFF managed Git hook/);

  const worktree = path.join(path.dirname(root), `${path.basename(root)}-chained`);
  roots.push(worktree);
  let status = 0;
  try { git(root, 'worktree', 'add', '-q', '-b', 'chained', worktree); } catch (error) { status = error.status; }
  assert.equal(status, 3, 'the user hook status reaches Git');
  assert.equal(readFileSync(path.join(worktree, '.user-hook-ran'), 'utf8'), '1\n');
  assert.equal(read(worktree).enabledPlugins['riff@riff'], true);
});
