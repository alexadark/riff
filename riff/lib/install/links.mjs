import { appendFileSync, existsSync, lstatSync, readFileSync, readlinkSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { run } from '../core/cli.mjs';
import { CODEX_FRAMEWORK_DIR, CODEX_STATE_DIR, ensureDir, FRAMEWORK_DIR, frameworkDirFor, pathExists, PLUGIN_ROOT, STATE_DIR, stateDirFor } from '../core/paths.mjs';
import { CLAUDE_SETTINGS } from '../hosts/hooks/claude.mjs';

export function ensureFrameworkLink(root, name = frameworkDirFor(root)) {
  const target = path.join(root, name);
  if (pathExists(target)) {
    const stat = lstatSync(target);
    if (!stat.isSymbolicLink()) throw new Error(`${name} already exists and is not a symlink; preserving it`);
    let resolved;
    try { resolved = path.resolve(path.dirname(target), readlinkSync(target)); } catch (error) { throw new Error(`cannot read ${name} symlink: ${error.message}`); }
    if (resolved !== PLUGIN_ROOT) throw new Error(`${name} points to ${resolved}; expected permanent RIFF folder ${PLUGIN_ROOT}`);
    return false;
  }
  symlinkSync(path.relative(root, PLUGIN_ROOT), target);
  return true;
}

export function ensureCompatibilityLinks(root) {
  // Skills name .riff-cli, so projects that still keep pre-rename state get the link too.
  if (!pathExists(path.join(root, FRAMEWORK_DIR))) ensureFrameworkLink(root, FRAMEWORK_DIR);
  if (stateDirFor(root) !== STATE_DIR) return;
  if (!pathExists(path.join(root, CODEX_FRAMEWORK_DIR))) ensureFrameworkLink(root, CODEX_FRAMEWORK_DIR);
  if (!pathExists(path.join(root, CODEX_STATE_DIR))) symlinkSync(STATE_DIR, path.join(root, CODEX_STATE_DIR));
}

export function excludeLocalState(root) {
  const exclude = path.resolve(root, run('git', ['rev-parse', '--git-path', 'info/exclude'], { cwd: root }));
  ensureDir(exclude, true);
  const current = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
  const lines = new Set(current.split('\n'));
  // Links are files to Git, so they need bare patterns. Exclusion never hides a tracked link.
  const entries = stateDirFor(root) === STATE_DIR ? [`${STATE_DIR}/`, FRAMEWORK_DIR, CODEX_STATE_DIR, CODEX_FRAMEWORK_DIR] : [`${CODEX_STATE_DIR}/`, FRAMEWORK_DIR];
  // Codex hooks and skill links are machine-local too: they point into this machine's RIFF install.
  const missing = [...entries, '.uxtest/runs/', CLAUDE_SETTINGS, '.codex/hooks.json', '.agents/skills/riff-codex-*'].filter((line) => !lines.has(line));
  if (missing.length) appendFileSync(exclude, `${current && !current.endsWith('\n') ? '\n' : ''}# RIFF worktree-local state\n${missing.join('\n')}\n`);
}
