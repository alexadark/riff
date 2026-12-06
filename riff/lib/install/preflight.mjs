import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { riffVersion, run } from '../core/cli.mjs';
import { otherWorktrees } from '../core/git.mjs';
import { frameworkDirFor, pathExists, PLUGIN_ROOT, STATE_DIR, stateDirFor } from '../core/paths.mjs';
import { CLAUDE_SETTINGS } from '../hosts/hooks/claude.mjs';
import { inside, localPath } from '../safety.mjs';
import { GIT_HOOK_MARKER, gitHooksDir, LEGACY_GIT_HOOK_MARKER } from './git-hooks.mjs';
import { OLD_GIT_HOOK_MARKER, OLD_STATE_DIR } from './migrate.mjs';
import { versionsDir } from './versions.mjs';

// After migration the state folder of the old name links to this checkout's .riff-data; a link elsewhere would split state.
export function refuseForeignStateLink(root) {
  const link = path.join(root, OLD_STATE_DIR);
  if (pathExists(path.join(root, STATE_DIR)) || !pathExists(link) || !lstatSync(link).isSymbolicLink()) return;
  const target = path.resolve(root, readlinkSync(link));
  if (target === path.join(root, STATE_DIR)) return;
  throw new Error(`${OLD_STATE_DIR} links to ${target}; state shared with another checkout is not supported. Copy that state into this checkout as ${STATE_DIR} or remove the link, then run resync again`);
}

export function installationPreflight(root) {
  refuseForeignStateLink(root);
  const directory = gitHooksDir(root);
  for (const name of [stateDirFor(root), '.codex', '.claude', '.agents', '.agents/skills']) {
    const target = localPath(root, name);
    if (existsSync(target) && !statSync(target).isDirectory()) throw new Error(`${name} must be a directory`);
  }
  for (const name of ['pre-commit', 'commit-msg']) {
    const target = path.join(directory, name);
    if (pathExists(target) && (!existsSync(target) || !statSync(target).isFile())) throw new Error(`existing Git hook must resolve to a regular file: ${name}`);
  }
  const common = realpathSync(run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root }));
  const exclude = path.resolve(root, run('git', ['rev-parse', '--git-path', 'info/exclude'], { cwd: root }));
  localPath(inside(root, exclude) ? root : common, exclude);
  for (const name of [stateDirFor(root), '.codex/hooks.json', CLAUDE_SETTINGS, '.agents/skills']) localPath(root, name);
}

export const PLUGIN_CACHE_MARKER = `${path.sep}plugins${path.sep}cache${path.sep}`;

// Read-only prerequisite check for riff init: what installation would touch and what should stop it.
export function initCheck(root) {
  const problems = [];
  const notes = [];
  try { installationPreflight(root); } catch (error) { problems.push(error.message); }
  if (PLUGIN_ROOT.includes(PLUGIN_CACHE_MARKER)) problems.push(`this RIFF copy is inside a plugin cache (${PLUGIN_ROOT}); the .riff-cli link would break at the next plugin update. Run init from the RIFF source checkout`);
  const common = realpathSync(run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root }));
  if (path.dirname(common) !== realpathSync(root)) notes.push(`this is a linked worktree; Git hooks are shared with the main checkout ${path.dirname(common)}. Prefer running init there`);
  for (const worktree of otherWorktrees(root)) {
    let changes = 0;
    try { changes = run('git', ['status', '--porcelain'], { cwd: worktree }).split('\n').filter(Boolean).length; } catch {}
    notes.push(`linked worktree ${worktree}${changes ? ` has ${changes} uncommitted change(s): someone may be working there; wait until that work is finished` : ' shares the Git hooks'}`);
  }
  let hooksPath = null;
  try { hooksPath = run('git', ['config', '--local', '--get', 'core.hooksPath'], { cwd: root }) || null; } catch {}
  if (hooksPath) notes.push(`core.hooksPath is set to ${hooksPath}`);
  try {
    const directory = gitHooksDir(root);
    for (const name of ['pre-commit', 'commit-msg']) {
      const target = path.join(directory, name);
      if (!existsSync(target)) continue;
      const content = readFileSync(target, 'utf8');
      if ([GIT_HOOK_MARKER, OLD_GIT_HOOK_MARKER, LEGACY_GIT_HOOK_MARKER].some((marker) => content.includes(marker))) notes.push(`RIFF ${name} wrapper already installed: init refreshes it`);
      else notes.push(`existing ${name} hook will be kept and chained: ${target}`);
    }
  } catch {}
  if (pathExists(path.join(root, STATE_DIR))) notes.push(`${STATE_DIR}/ already exists: init updates the managed files like resync and keeps the state`);
  const touches = ['Git pre-commit and commit-msg hooks (shared by every worktree)', '.git/info/exclude', CLAUDE_SETTINGS, '.codex/hooks.json', '.agents/skills/riff-*', '.codex/agents/riff-*', `${STATE_DIR}/`, `${frameworkDirFor(root)} (link to an installed RIFF version in ${versionsDir()})`, 'the dashboard registry in ~/.config/riff-dashboard'];
  return { ok: problems.length === 0, root, riff: PLUGIN_ROOT, version: riffVersion(), problems, notes, touches, nonInteractiveDefaults: 'language=en, scope=production, autonomy=loop (pass --language, --scope and --autonomy explicitly)' };
}
