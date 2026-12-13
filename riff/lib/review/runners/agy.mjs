import { spawnSync } from 'node:child_process';
import { SCHEMA_FILE, errorTail, unavailableReason } from '../output.mjs';

// The Antigravity CLI (`agy`) as a reviewer bridge. It serves Gemini models (and a few others): the family is the
// vendor of the model it runs.
export function binary(env) {
  return env.RIFF_REVIEW_AGY_BIN || 'agy';
}

export function family(entry) {
  return /^(?:claude|anthropic)/i.test(String(entry?.model ?? '')) ? 'anthropic' : 'google';
}

// agy names the effort inside the model (a name ending in `-high`): the reviewer ID carries that level, or the
// profile's own `effort` when it sets one, else "default".
const LEVEL = /-(none|low|medium|high|xhigh|max)$/;
export function label(entry) {
  return entry.effort ?? String(entry.model ?? '').match(LEVEL)?.[1] ?? 'default';
}

// Headless agy has no prompt for permissions: anything not allowed is denied, and the deny list closes the rest. The
// reviewer reads files and nothing else: no shell command, no file write, no MCP tool, no URL. A `.env` read is refused
// by agy's own approval step (headless, it can't ask), which a probe confirmed; the two .env rules repeat it.
// `--sandbox` adds the terminal restrictions of the CLI on top.
export const AGY_REVIEW_SETTINGS = {
  permissions: {
    deny: ['command(*)', 'write_file(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)', 'read_file(**/.env)', 'read_file(**/.env.*)'],
  },
};

// The process may get a little longer than agy's own limit, so a turn that hits it still prints its error.
const KILL_MARGIN_MS = 15_000;
// The prompt goes as one argument (agy reads no prompt from standard input). The system limit is about 1 MB of
// arguments and environment together; a prompt past this is refused before the call.
export const MAX_PROMPT_BYTES = 768 * 1024;

// The verdict, strictly: the structured output agy validated against the schema, else the whole response as one JSON
// object. Prose around it, a code fence or several objects are not a verdict.
export function verdictText(wrapper) {
  if (wrapper?.structured_output && typeof wrapper.structured_output === 'object' && !Array.isArray(wrapper.structured_output)) return { raw: JSON.stringify(wrapper.structured_output) };
  const response = typeof wrapper?.response === 'string' ? wrapper.response.trim() : '';
  if (!response) return { invalid: 'no output message' };
  try {
    const value = JSON.parse(response);
    if (value && typeof value === 'object' && !Array.isArray(value)) return { raw: response };
  } catch { /* not one JSON object */ }
  return { invalid: 'output is not one JSON object' };
}

// What agy says when it stops: its error, its finish reason and the actions it denied.
function failureText(wrapper, result) {
  const parts = [wrapper?.error, wrapper?.finished_reason && wrapper.finished_reason !== 'stop' ? `finished: ${wrapper.finished_reason}` : null];
  if (Array.isArray(wrapper?.denied_actions) && wrapper.denied_actions.length) parts.push(`denied: ${wrapper.denied_actions.map((item) => item?.display_name ?? item?.action).join(', ')}`);
  const said = parts.filter(Boolean).join('; ');
  return said || `${result.stderr ?? ''}\n${result.stdout ?? ''}`;
}

export function run(entry, effort, prompt, workdir, settings, env) {
  const bin = binary(env);
  if (Buffer.byteLength(prompt) > MAX_PROMPT_BYTES) return { unavailable: `prompt-too-large: ${Buffer.byteLength(prompt)} bytes` };
  const timeoutMs = settings.timeoutMs ?? settings.timeoutSeconds * 1000;
  const args = [
    '--sandbox', '--disable-slash-commands',
    '--settings', JSON.stringify(AGY_REVIEW_SETTINGS),
    '--model', entry.model,
    '--output-format', 'json', '--json-schema', SCHEMA_FILE,
    '--print-timeout', `${Math.max(1, Math.floor(timeoutMs / 1000))}s`,
    // Attached to the flag, so a prompt that starts with a dash is never read as an option.
    `--print=${prompt}`,
  ];
  const result = spawnSync(bin, args, { cwd: workdir, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs + KILL_MARGIN_MS, maxBuffer: 64 * 1024 * 1024 });
  if (result.error?.code === 'ENOENT' || result.error?.code === 'EACCES') return { unavailable: 'cli-missing' };
  if (result.error?.code === 'ETIMEDOUT' || result.signal === 'SIGTERM') return { unavailable: 'timeout' };
  if (result.error) return { unavailable: `error: ${errorTail(result.error.message)}` };
  let wrapper = null;
  try { wrapper = JSON.parse(String(result.stdout ?? '').trim()); } catch { /* not the JSON wrapper */ }
  if (wrapper && typeof wrapper === 'object' && /time ?limit|timed? ?out|deadline/i.test(`${wrapper.error ?? ''} ${wrapper.finished_reason ?? ''}`)) return { unavailable: 'timeout' };
  if (result.status !== 0 || !wrapper || wrapper.status !== 'SUCCESS') {
    if (result.status === 0 && !wrapper) return { invalid: 'output is not JSON' };
    const text = failureText(wrapper, result);
    return { unavailable: unavailableReason(text) ?? `error: ${errorTail(text)}` };
  }
  const verdict = verdictText(wrapper);
  // A turn whose tools were denied and that wrote no verdict didn't review anything.
  if (verdict.invalid && Array.isArray(wrapper.denied_actions) && wrapper.denied_actions.length) return { invalid: `${verdict.invalid}; ${failureText(wrapper, result)}` };
  return verdict.invalid ? verdict : { raw: verdict.raw, model: entry.model };
}
