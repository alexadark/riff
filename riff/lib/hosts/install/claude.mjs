import { ensureDir, frameworkDirFor, readJson, writeJson } from '../../core/paths.mjs';
import { localPath } from '../../safety.mjs';
import { CLAUDE_SETTINGS, mergeClaudeSettings } from '../hooks/claude.mjs';

// Claude Code's machine-local project settings: RIFF hooks, compaction window and plugin.
export function writeClaudeSettings(root) {
  const claudeFile = localPath(root, CLAUDE_SETTINGS);
  ensureDir(claudeFile, true);
  const claudeSettings = mergeClaudeSettings(readJson(claudeFile, false), { frameworkDir: frameworkDirFor(root) });
  writeJson(claudeFile, claudeSettings);
  return claudeSettings;
}
