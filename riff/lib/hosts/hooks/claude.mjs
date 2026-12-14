import path from 'node:path';
import { CLI_SCRIPT } from '../../core/paths.mjs';
import { mergeHooks } from './codex.mjs';

// Claude Code reads machine-local project settings. Compaction at 300K keeps a long session focused.
export const CLAUDE_SETTINGS = path.join('.claude', 'settings.local.json');
export const CLAUDE_COMPACT_WINDOW = 300000;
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
  // A lower window the user chose is kept; a missing or higher one is set to the RIFF window.
  if (!(Number(settings.autoCompactWindow) <= CLAUDE_COMPACT_WINDOW)) settings.autoCompactWindow = CLAUDE_COMPACT_WINDOW;
  if (settings.enabledPlugins !== undefined && (typeof settings.enabledPlugins !== 'object' || Array.isArray(settings.enabledPlugins))) throw new Error(`${CLAUDE_SETTINGS} enabledPlugins must be an object`);
  settings.enabledPlugins ??= {};
  for (const plugin of CLAUDE_PLUGINS) settings.enabledPlugins[plugin] ??= true;
  for (const plugin of RETIRED_CLAUDE_PLUGINS) delete settings.enabledPlugins[plugin];
  return settings;
}

// The common fields every hook input of this host carries: a session ID, the hook event name and the transcript
// path (null in a session without one). Its inputs never carry `turn_id`, which another host sends on every input. A
// payload missing any of these is not this host's, so an unknown or future host is never taken for this one.
function ownInput(payload) {
  return Boolean(payload) && typeof payload === 'object' && !Array.isArray(payload)
    && !Object.hasOwn(payload, 'turn_id')
    && typeof payload.session_id === 'string' && payload.session_id.length > 0
    && typeof payload.hook_event_name === 'string' && payload.hook_event_name.length > 0
    && Object.hasOwn(payload, 'transcript_path') && (payload.transcript_path === null || typeof payload.transcript_path === 'string');
}

// The turn end as this host sends and reads it. Its Stop input has no `turn_id`; `stop_hook_active` says a Stop
// hook already held this turn. A subagent's turn end comes as SubagentStop (newer versions also pass `agent_id`).
// `decision: "block"` with a reason keeps the agent working and hands it the reason.
export const turnEnd = {
  recognizes: ownInput,
  read: (payload) => ({ subagent: payload.hook_event_name === 'SubagentStop' || typeof payload.agent_id === 'string', heldBefore: payload.stop_hook_active === true }),
  hold: (message) => ({ decision: 'block', reason: message }),
  heldMessage: (output) => (output?.decision === 'block' && typeof output.reason === 'string' ? output.reason : null),
  input: ({ subagent = false, heldBefore = false } = {}) => ({
    session_id: 'session-standin', transcript_path: null, cwd: process.cwd(), permission_mode: 'default',
    hook_event_name: subagent ? 'SubagentStop' : 'Stop', stop_hook_active: heldBefore,
    ...(subagent ? { agent_id: 'agent-standin', agent_type: 'worker' } : {}),
  }),
};
