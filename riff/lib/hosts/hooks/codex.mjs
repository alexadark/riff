import path from 'node:path';
import { quote, sha, shellQuote } from '../../core/cli.mjs';
import { CLI_SCRIPT, LEGACY_FRAMEWORK_DIR, PLUGIN_ROOT } from '../../core/paths.mjs';
import { OLD_HOOK_ID } from '../../install/migrate.mjs';

export const HOOK_ID = 'riff-managed-hook:';
// The original RIFF framework's identifier: its hooks are foreign unless that framework's install was RIFF's own.
export const LEGACY_HOOK_ID = 'riff-hook:';

// A hook entry RIFF manages, under this name or the old one: rewriting replaces both, so none runs twice.
export function isManagedHook(command) {
  return command.includes(HOOK_ID) || command.includes(OLD_HOOK_ID);
}

// Claude Code runs project hooks in every linked worktree of a session, for example a subagent
// with worktree isolation, where the machine-local framework link is absent. Its commands
// therefore resolve the CLI like the Git wrappers: this checkout, the main checkout, then the
// RIFF copy the project links to. Codex reads hooks only from the checkout's own .codex/hooks.json.
export function sessionHookCliResolver(frameworkDir, frameworkRoot = PLUGIN_ROOT) {
  return [
    `riff_cli="$(git rev-parse --show-toplevel 2>/dev/null)/${frameworkDir}/bin/riff.mjs";`,
    `[ -f "$riff_cli" ] || riff_cli="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)")/${frameworkDir}/bin/riff.mjs";`,
    `[ -f "$riff_cli" ] || riff_cli=${shellQuote(path.join(frameworkRoot, 'bin', 'riff.mjs'))};`,
  ].join(' ');
}

export function desiredHooks(script = CLI_SCRIPT, host = 'codex') {
  // A { frameworkDir, frameworkRoot } script asks for the worktree-aware resolver instead of a fixed path.
  const cli = typeof script === 'object' ? `${sessionHookCliResolver(script.frameworkDir, script.frameworkRoot)} /usr/bin/env node "$riff_cli"` : `/usr/bin/env node ${quote(script)}`;
  const handler = (name, extra = {}) => ({
    type: 'command',
    command: `${cli} hook ${name} --id ${HOOK_ID}${name}`,
    timeout: 10,
    ...extra,
  });
  // additionalContextLimit is a Codex field; Claude Code edits through Edit, Write, MultiEdit and NotebookEdit.
  const limit = (size) => (host === 'codex' ? { additionalContextLimit: size } : {});
  const tools = host === 'codex' ? 'Bash|apply_patch|Edit|Write|mcp__.*' : 'Bash|Edit|Write|MultiEdit|NotebookEdit|mcp__.*';
  // A Claude Code Bash call names no edited file, so the post-edit scan has nothing to read there;
  // the pre-commit hook scans what Bash stages. Codex keeps Bash: apply_patch can arrive through it.
  const editTools = host === 'codex' ? tools : 'Edit|Write|MultiEdit|NotebookEdit|mcp__.*';
  return {
    SessionStart: [{ matcher: 'startup|resume|clear|compact', hooks: [handler('session-start', { statusMessage: 'Loading RIFF project context', ...limit(800) })] }],
    PreCompact: [{ matcher: 'manual|auto', hooks: [handler('pre-compact', { statusMessage: 'Saving RIFF checkpoint' })] }],
    PreToolUse: [{ matcher: tools, hooks: [handler('pre-tool', { statusMessage: 'Checking RIFF safety boundary' })] }],
    PostToolUse: [{ matcher: editTools, hooks: [handler('post-tool', { statusMessage: 'Recording RIFF change signals', ...limit(900) })] }],
    Stop: [{ hooks: [handler('stop', { statusMessage: 'Checking RIFF handoff' })] }],
    SessionEnd: [{ hooks: [handler('session-end', { timeout: 3 })] }],
  };
}

export function isLegacyCodexHook(command) {
  return command.includes(LEGACY_HOOK_ID) && command.includes(`/${LEGACY_FRAMEWORK_DIR}/bin/riff.mjs`);
}

export function mergeHooks(existing, script = CLI_SCRIPT, removeLegacyCodexHooks = false, machineManaged = false, host = 'codex') {
  const result = existing ?? (host === 'codex' ? { description: 'Project-local Codex hooks.' } : {});
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('hooks.json root must be an object');
  if (result.hooks !== undefined && (typeof result.hooks !== 'object' || Array.isArray(result.hooks))) throw new Error('hooks.json hooks must be an object');
  result.hooks ??= {};
  for (const [eventName, groups] of Object.entries(result.hooks)) {
    if (!Array.isArray(groups)) throw new Error(`hooks.${eventName} must be an array`);
    result.hooks[eventName] = groups
      .map((group) => ({
        ...group,
        hooks: (group.hooks ?? []).filter((hook) => {
          const command = String(hook.command ?? '');
          return !isManagedHook(command) && !(removeLegacyCodexHooks && isLegacyCodexHook(command));
        }),
      }))
      .filter((group) => group.hooks.length > 0);
  }
  for (const [eventName, groups] of Object.entries(machineManaged ? {} : desiredHooks(script, host))) {
    result.hooks[eventName] ??= [];
    result.hooks[eventName].push(...groups);
  }
  if (host === 'codex') result.description ??= 'Project-local Codex hooks.';
  return result;
}

// What a hook configuration runs, for a relink plan: how many RIFF hooks, their identifiers and their CLI link.
function describeHooks(config) {
  const commands = Object.values(config?.hooks ?? {}).flat().flatMap((group) => group.hooks ?? []).map((hook) => String(hook.command ?? '')).filter(isManagedHook);
  if (!commands.length) return 'no RIFF hook';
  const ids = [...new Set(commands.map((command) => command.match(/--id ([a-z-]+:)/)?.[1]).filter(Boolean))];
  const links = [...new Set(commands.map((command) => command.match(/(\.riff-[a-z]+)\/bin\/riff\.mjs/)?.[1]).filter(Boolean))];
  return `${commands.length} hooks ${ids.join(', ')} through ${links.join(', ')}`;
}

// A relink action for a hook file: the identifier changes, or only the command that reaches the RIFF copy.
export function hookAction(file, before, after) {
  const from = describeHooks(before);
  const to = describeHooks(after);
  return { kind: from.split(' through ')[0] === to.split(' through ')[0] ? 'hook command' : 'hook identifier', path: file, from, to };
}

export function hooksHash(hooks) {
  const managed = [];
  for (const [eventName, groups] of Object.entries(hooks.hooks ?? {})) {
    for (const group of groups) {
      for (const hook of group.hooks ?? []) {
        if (isManagedHook(String(hook.command ?? ''))) managed.push([eventName, group.matcher ?? '', hook]);
      }
    }
  }
  return sha(JSON.stringify(managed));
}

// The turn end as this host sends and reads it. Its Stop input carries `turn_id` (a field of its own) and
// `stop_hook_active` when a Stop hook already continued the turn; a subagent's turn end comes as SubagentStop
// with `agent_id`. `decision: "block"` with a reason makes it continue, the reason being the next prompt.
export const turnEnd = {
  recognizes: (payload) => typeof payload?.turn_id === 'string',
  read: (payload) => ({ subagent: payload.hook_event_name === 'SubagentStop' || typeof payload.agent_id === 'string', heldBefore: payload.stop_hook_active === true }),
  hold: (message) => ({ decision: 'block', reason: message }),
  heldMessage: (output) => (output?.decision === 'block' && typeof output.reason === 'string' ? output.reason : null),
  input: ({ subagent = false, heldBefore = false } = {}) => ({
    session_id: 'session-standin', transcript_path: null, cwd: process.cwd(), model: 'standin', turn_id: 'turn-standin',
    hook_event_name: subagent ? 'SubagentStop' : 'Stop', stop_hook_active: heldBefore, last_assistant_message: null,
    ...(subagent ? { agent_id: 'agent-standin', agent_type: 'worker', agent_transcript_path: null } : {}),
  }),
};
