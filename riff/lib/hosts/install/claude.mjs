import { copyFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { mainCheckoutOf } from '../../core/git.mjs';
import { ensureDir, FRAMEWORK_DIR, frameworkDirFor, frameworkTarget, readJson, writeJson } from '../../core/paths.mjs';
import { localPath } from '../../safety.mjs';
import { CLAUDE_MARKETPLACE, CLAUDE_SETTINGS, mergeClaudeSettings } from '../hooks/claude.mjs';
import { hookAction, isManagedHook, mergeHooks } from '../hooks/codex.mjs';

// Claude Code's machine-local project settings: RIFF hooks, compaction window, plugin and its marketplace, all
// pointing at the RIFF copy the project links to.
export function writeClaudeSettings(root) {
  const claudeFile = localPath(root, CLAUDE_SETTINGS);
  ensureDir(claudeFile, true);
  const claudeSettings = mergeClaudeSettings(readJson(claudeFile, false), { frameworkDir: frameworkDirFor(root), frameworkRoot: frameworkTarget(root) });
  writeJson(claudeFile, claudeSettings);
  return claudeSettings;
}

// This host's part of a relink plan: its hook commands and the marketplace path, both written in its settings.
export function relinkActions(root, { frameworkRoot }) {
  const file = path.join(root, CLAUDE_SETTINGS);
  if (!existsSync(file)) return [];
  const existing = readJson(file);
  const next = mergeClaudeSettings(structuredClone(existing), { frameworkDir: FRAMEWORK_DIR, frameworkRoot });
  if (JSON.stringify(next) === JSON.stringify(existing)) return [];
  const actions = [];
  if (JSON.stringify(next.hooks) !== JSON.stringify(existing.hooks)) actions.push(hookAction(CLAUDE_SETTINGS, existing, next));
  const before = existing.extraKnownMarketplaces?.[CLAUDE_MARKETPLACE]?.source?.path;
  if (before !== frameworkRoot) actions.push({ kind: 'marketplace path', path: CLAUDE_SETTINGS, from: before ?? '(none)', to: frameworkRoot });
  if (!actions.length) actions.push({ kind: 'settings', path: CLAUDE_SETTINGS, from: '', to: 'RIFF defaults added' });
  actions[0].apply = () => writeJson(file, next);
  return actions;
}

// RIFF's hook groups in a settings hooks object, each group reduced to its RIFF entries.
function riffHookGroups(hooks) {
  return Object.fromEntries(Object.entries(hooks ?? {}).map(([event, groups]) => [event, (Array.isArray(groups) ? groups : [])
    .map((group) => ({ ...group, hooks: (group.hooks ?? []).filter((hook) => isManagedHook(String(hook.command ?? ''))) }))
    .filter((group) => group.hooks.length)]).filter(([, groups]) => groups.length));
}

// A linked worktree's settings with the main checkout's enabled plugins and RIFF hooks merged in. The worktree's
// own plugin choices and every other key stay; RIFF hooks are replaced only when they differ from the main ones.
function mergeWorktreeClaudeSettings(main, existing) {
  for (const [name, value] of [['main checkout', main], ['worktree', existing]]) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${CLAUDE_SETTINGS} of the ${name} must be an object`);
  }
  const next = structuredClone(existing);
  if (main.enabledPlugins && typeof main.enabledPlugins === 'object' && !Array.isArray(main.enabledPlugins)) {
    if (next.enabledPlugins !== undefined && (typeof next.enabledPlugins !== 'object' || Array.isArray(next.enabledPlugins))) throw new Error(`${CLAUDE_SETTINGS} enabledPlugins must be an object`);
    next.enabledPlugins = { ...main.enabledPlugins, ...next.enabledPlugins };
  }
  const wanted = riffHookGroups(main.hooks);
  if (JSON.stringify(riffHookGroups(next.hooks)) !== JSON.stringify(wanted)) {
    const hooks = mergeHooks({ hooks: next.hooks }, undefined, false, true, 'claude').hooks;
    for (const [event, groups] of Object.entries(wanted)) (hooks[event] ??= []).push(...groups);
    next.hooks = hooks;
  }
  return next;
}

// Called by the post-checkout hook. Claude Code settings are untracked, so a new linked worktree starts without the
// ones RIFF wrote in the main checkout. Brings them into the linked worktree at `root`: a copy when the worktree has
// none, otherwise a merge of the enabled plugins and RIFF hooks. Returns what it did.
export function shareWorktreeSettings(root) {
  const main = mainCheckoutOf(root);
  if (!main) return 'main checkout';
  const source = path.join(main, CLAUDE_SETTINGS);
  if (!existsSync(source)) return 'no settings in the main checkout';
  const target = localPath(root, CLAUDE_SETTINGS);
  if (!existsSync(target)) {
    ensureDir(target, true);
    copyFileSync(source, target);
    return 'copied';
  }
  const existing = readJson(target);
  const next = mergeWorktreeClaudeSettings(readJson(source), existing);
  if (JSON.stringify(next) === JSON.stringify(existing)) return 'up to date';
  writeJson(target, next);
  return 'merged';
}

// Why the linked worktree at `worktree` lacks the main checkout's RIFF settings, or null when it has them.
export function worktreeClaudeSettingsGap(main, worktree) {
  const source = path.join(main, CLAUDE_SETTINGS);
  if (!existsSync(source)) return null;
  const target = path.join(worktree, CLAUDE_SETTINGS);
  if (!existsSync(target)) return `no ${CLAUDE_SETTINGS}: no RIFF plugin or hooks there`;
  const existing = readJson(target);
  const next = mergeWorktreeClaudeSettings(readJson(source), existing);
  const gaps = [];
  if (JSON.stringify(next.enabledPlugins) !== JSON.stringify(existing.enabledPlugins)) gaps.push('enabled plugins');
  if (JSON.stringify(next.hooks) !== JSON.stringify(existing.hooks)) gaps.push('RIFF hooks');
  return gaps.length ? `${CLAUDE_SETTINGS} lacks the main checkout's ${gaps.join(' and ')}` : null;
}
