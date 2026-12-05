import path from 'node:path';
import { CLI_SCRIPT } from '../../core/paths.mjs';
import { mergeHooks } from './codex.mjs';

// Claude Code reads machine-local project settings; compaction stays above the 300K auto-handoff.
export const CLAUDE_SETTINGS = path.join('.claude', 'settings.local.json');
export const CLAUDE_COMPACT_WINDOW = 400000;
export const CLAUDE_MARKETPLACE = 'riff';
export const CLAUDE_PLUGINS = [`riff@${CLAUDE_MARKETPLACE}`];
// Plugins RIFF once enabled and no longer ships; resync removes them from project settings.
export const RETIRED_CLAUDE_PLUGINS = [`riff-cockpit@${CLAUDE_MARKETPLACE}`];

export function mergeClaudeSettings(existing, script = CLI_SCRIPT) {
  const settings = existing ?? {};
  if (typeof settings !== 'object' || Array.isArray(settings)) throw new Error(`${CLAUDE_SETTINGS} root must be an object`);
  settings.hooks = mergeHooks({ hooks: settings.hooks }, script, false, false, 'claude').hooks;
  settings.autoCompactWindow ??= CLAUDE_COMPACT_WINDOW;
  if (settings.enabledPlugins !== undefined && (typeof settings.enabledPlugins !== 'object' || Array.isArray(settings.enabledPlugins))) throw new Error(`${CLAUDE_SETTINGS} enabledPlugins must be an object`);
  settings.enabledPlugins ??= {};
  for (const plugin of CLAUDE_PLUGINS) settings.enabledPlugins[plugin] ??= true;
  for (const plugin of RETIRED_CLAUDE_PLUGINS) delete settings.enabledPlugins[plugin];
  return settings;
}
