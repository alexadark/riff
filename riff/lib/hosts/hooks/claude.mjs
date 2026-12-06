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

// The marketplace entry of a project: the RIFF copy its framework link resolves to.
function marketplaceEntry(frameworkRoot) {
  return { source: { source: 'directory', path: frameworkRoot } };
}

export function mergeClaudeSettings(existing, script = CLI_SCRIPT) {
  const settings = existing ?? {};
  if (typeof settings !== 'object' || Array.isArray(settings)) throw new Error(`${CLAUDE_SETTINGS} root must be an object`);
  settings.hooks = mergeHooks({ hooks: settings.hooks }, script, false, false, 'claude').hooks;
  if (script?.frameworkRoot) {
    if (settings.extraKnownMarketplaces !== undefined && (typeof settings.extraKnownMarketplaces !== 'object' || Array.isArray(settings.extraKnownMarketplaces))) throw new Error(`${CLAUDE_SETTINGS} extraKnownMarketplaces must be an object`);
    settings.extraKnownMarketplaces = { ...settings.extraKnownMarketplaces, [CLAUDE_MARKETPLACE]: marketplaceEntry(script.frameworkRoot) };
  }
  settings.autoCompactWindow ??= CLAUDE_COMPACT_WINDOW;
  if (settings.enabledPlugins !== undefined && (typeof settings.enabledPlugins !== 'object' || Array.isArray(settings.enabledPlugins))) throw new Error(`${CLAUDE_SETTINGS} enabledPlugins must be an object`);
  settings.enabledPlugins ??= {};
  for (const plugin of CLAUDE_PLUGINS) settings.enabledPlugins[plugin] ??= true;
  for (const plugin of RETIRED_CLAUDE_PLUGINS) delete settings.enabledPlugins[plugin];
  return settings;
}

// The turn end as this host sends and reads it. Its Stop input has no `turn_id`; `stop_hook_active` says a Stop
// hook already held this turn. A subagent's turn end comes as SubagentStop (newer versions also pass `agent_id`).
// `decision: "block"` with a reason keeps the agent working and hands it the reason.
export const turnEnd = {
  recognizes: (payload) => Boolean(payload) && typeof payload === 'object' && payload.turn_id === undefined,
  read: (payload) => ({ subagent: payload.hook_event_name === 'SubagentStop' || typeof payload.agent_id === 'string', heldBefore: payload.stop_hook_active === true }),
  hold: (message) => ({ decision: 'block', reason: message }),
  heldMessage: (output) => (output?.decision === 'block' && typeof output.reason === 'string' ? output.reason : null),
  input: ({ subagent = false, heldBefore = false } = {}) => ({
    session_id: 'session-standin', transcript_path: null, cwd: process.cwd(), permission_mode: 'default',
    hook_event_name: subagent ? 'SubagentStop' : 'Stop', stop_hook_active: heldBefore,
    ...(subagent ? { agent_id: 'agent-standin', agent_type: 'worker' } : {}),
  }),
};
