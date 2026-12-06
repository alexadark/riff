import { appendFileSync, existsSync, lstatSync, readFileSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { run } from '../core/cli.mjs';
import { ensureDir, FRAMEWORK_DIR, frameworkDirFor, pathExists, pathsFor, readJson, STATE_DIR, stateDirFor } from '../core/paths.mjs';
import { CLAUDE_SETTINGS } from '../hosts/hooks/claude.mjs';
import { AGENTS_FOLDER, SKILL_PREFIX } from '../hosts/install/codex.mjs';
import { OLD_FRAMEWORK_DIR, OLD_STATE_DIR } from './migrate.mjs';
import { ensureVersion } from './versions.mjs';

// The installed version a project should run: the one its configuration records, else the running one.
function projectVersionDir(root) {
  return ensureVersion(readJson(pathsFor(root).config, false)?.riff?.version);
}

// A missing framework link points at an installed version, never at a working checkout. An existing link is
// changed only by `riff use` or `riff relink`, so a project in the middle of a phase keeps the RIFF it runs.
export function ensureFrameworkLink(root, name = frameworkDirFor(root)) {
  const target = path.join(root, name);
  if (pathExists(target)) {
    if (!lstatSync(target).isSymbolicLink()) throw new Error(`${name} already exists and is not a symlink; preserving it`);
    return false;
  }
  symlinkSync(projectVersionDir(root), target);
  return true;
}

// The lines .git/info/exclude lacks for a project whose state folder is `stateDir`, and the file itself.
export function missingExcludes(root, stateDir = stateDirFor(root)) {
  const file = path.resolve(root, run('git', ['rev-parse', '--git-path', 'info/exclude'], { cwd: root }));
  const lines = new Set((existsSync(file) ? readFileSync(file, 'utf8') : '').split('\n'));
  // Links are files to Git, so they need bare patterns. Exclusion never hides a tracked link.
  const entries = stateDir === STATE_DIR ? [`${STATE_DIR}/`, FRAMEWORK_DIR] : [`${OLD_STATE_DIR}/`, FRAMEWORK_DIR];
  // Links of the old names left by a migration stay out of Git until `riff relink` removes them.
  if (stateDir === STATE_DIR) entries.push(...[OLD_STATE_DIR, OLD_FRAMEWORK_DIR].filter((name) => pathExists(path.join(root, name)) && lstatSync(path.join(root, name)).isSymbolicLink()));
  // Host hooks, skill links and agent links are machine-local too: they point into this machine's RIFF install.
  const missing = [...entries, '.uxtest/runs/', CLAUDE_SETTINGS, '.codex/hooks.json', `.agents/skills/${SKILL_PREFIX}*`, `${AGENTS_FOLDER}/${SKILL_PREFIX}*`].filter((line) => !lines.has(line));
  return { file, missing };
}

export function excludeLocalState(root, stateDir = stateDirFor(root)) {
  const { file, missing } = missingExcludes(root, stateDir);
  if (!missing.length) return;
  ensureDir(file, true);
  const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
  appendFileSync(file, `${current && !current.endsWith('\n') ? '\n' : ''}# RIFF worktree-local state\n${missing.join('\n')}\n`);
}
