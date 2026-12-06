import { appendFileSync, existsSync, lstatSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { riffVersion, run } from '../core/cli.mjs';
import { ensureDir, FRAMEWORK_DIR, frameworkDirFor, pathExists, pathsFor, readJson, STATE_DIR, stateDirFor } from '../core/paths.mjs';
import { CLAUDE_SETTINGS } from '../hosts/hooks/claude.mjs';
import { AGENTS_LINK, SKILL_PREFIX } from '../hosts/install/codex.mjs';
import { OLD_FRAMEWORK_DIR, OLD_STATE_DIR } from './migrate.mjs';
import { ensureVersion, versionOf, versionsDir } from './versions.mjs';

function activePhase(root) {
  const state = readJson(pathsFor(root).state, false);
  return state?.phases?.find((phase) => phase.status === 'active')?.id ?? state?.activeWave?.phase ?? null;
}

// The version a project without `riff.version` runs: the copy behind a framework link of either name, else the
// version that last wrote its managed files.
function unrecordedVersion(root, config) {
  for (const name of [FRAMEWORK_DIR, OLD_FRAMEWORK_DIR]) {
    try { const version = versionOf(realpathSync(path.join(root, name))); if (version) return version; } catch { /* no link of that name */ }
  }
  return config?.managed?.version ?? null;
}

// The installed version a missing link points at: the one the configuration records as `riff.version`, else the
// running one. While a phase is active, a project that records none keeps the version it runs: the running one
// is refused when it differs.
function projectVersionDir(root) {
  const config = readJson(pathsFor(root).config, false);
  if (config?.riff?.version) return ensureVersion(config.riff.version);
  const phase = activePhase(root);
  const known = phase ? unrecordedVersion(root, config) : null;
  if (phase && known !== riffVersion()) {
    throw new Error(`${FRAMEWORK_DIR} is missing and phase ${phase} is active: this project ${known ? `runs RIFF ${known}` : 'records no RIFF version'} and this command is RIFF ${riffVersion()}, so the link is not recreated. `
      + `${known ? `Run resync with RIFF ${known} (node ${path.join(versionsDir(), known, 'bin', 'riff.mjs')} resync), or ` : ''}finish the phase, then choose the version with riff use VERSION`);
  }
  return ensureVersion();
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
  // Host hooks, skill links and the agent folder link are machine-local too: they point into this machine's RIFF install.
  const missing = [...entries, '.uxtest/runs/', CLAUDE_SETTINGS, '.codex/hooks.json', `.agents/skills/${SKILL_PREFIX}*`, AGENTS_LINK].filter((line) => !lines.has(line));
  return { file, missing };
}

export function excludeLocalState(root, stateDir = stateDirFor(root)) {
  const { file, missing } = missingExcludes(root, stateDir);
  if (!missing.length) return;
  ensureDir(file, true);
  const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
  appendFileSync(file, `${current && !current.endsWith('\n') ? '\n' : ''}# RIFF worktree-local state\n${missing.join('\n')}\n`);
}
