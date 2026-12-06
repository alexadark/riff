import { existsSync } from 'node:fs';
import path from 'node:path';
import { ensureDir, FRAMEWORK_DIR, frameworkDirFor, frameworkTarget, readJson, writeJson } from '../../core/paths.mjs';
import { localPath } from '../../safety.mjs';
import { CLAUDE_MARKETPLACE, CLAUDE_SETTINGS, mergeClaudeSettings } from '../hooks/claude.mjs';
import { hookAction } from '../hooks/codex.mjs';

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
