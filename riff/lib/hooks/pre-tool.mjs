import { homedir } from 'node:os';
import path from 'node:path';
import { event } from '../core/events.mjs';
import { noteHook } from '../run.mjs';
import { SECRET_PATTERNS } from '../safety.mjs';

function preTool(root, payload) {
  // A sign of life of the session (riff/lib/run.mjs): refreshes its heartbeat, or records it as the driver of a run
  // that has no live one.
  noteHook(root, payload);
  const serialized = JSON.stringify(payload.tool_input ?? {});
  const command = String(payload.tool_input?.command ?? payload.tool_input?.cmd ?? serialized);
  const destructive = [
    /\brm\s+-[^\n]*r[^\n]*f[^\n]*(?:\s\/\s|\s~\/?\s|\$HOME|\.\.)/i,
    /\bgit\s+(?:reset\s+--hard|clean\s+-[^\n]*f)/i,
    /\bgit\s+push\b[^\n;&|]*(?:\s--force(?:[\s;&|]|=|$)|\s-[A-Za-z]*f[A-Za-z]*(?:[\s;&|]|$))/,
    /\b(?:drop\s+(?:database|table)|truncate\s+table)\b/i,
  ].find((pattern) => pattern.test(command));
  if (destructive) {
    event(root, 'hook_block', { hook: 'destructive_guard', tool: payload.tool_name });
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'RIFF blocked a high-confidence destructive command. It could erase repository or database data. Narrow the target or obtain explicit destructive approval.' } };
  }
  if (SECRET_PATTERNS.some((pattern) => pattern.test(serialized))) {
    event(root, 'hook_block', { hook: 'secret_guard', tool: payload.tool_name });
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'RIFF blocked a likely production credential before it reached the tool. Remove the secret and use an approved secret store.' } };
  }
  const oldRiff = path.join(homedir(), 'DEV', 'frameworks', 'riff');
  const within = (parent, candidate) => {
    const relative = path.relative(parent, path.resolve(candidate));
    return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
  };
  const strings = (value) => typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
  const absolutePaths = strings(payload.tool_input).flatMap((value) =>
    [...value.matchAll(/(["'])(\/(?:Users|home|opt|var|tmp|private)\/.*?)\1|\/(?:Users|home|opt|var|tmp|private)\/[^\s"'`\\;,\)\]}]+/g)].map((match) => match[2] ?? match[0]));
  const legacy = root !== oldRiff && absolutePaths.some((candidate) => within(oldRiff, candidate));
  const outside = legacy || absolutePaths.some((candidate) => !within(root, candidate));
  if (outside) {
    event(root, 'hook_warning', { hook: 'boundary', tool: payload.tool_name });
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: legacy ? 'Boundary warning: this tool references the read-only legacy RIFF repository. Do not modify it, change its branch, or run processes there.' : 'Boundary warning: this tool references a path outside the current Git repository. Confirm that external path is within the user-authorized scope before writing.' } };
  }
  return {};
}

export const main = preTool;
