import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { SCHEMA_FILE, errorTail, unavailableReason } from '../output.mjs';

export function binary(env) {
  return env.RIFF_REVIEW_CLAUDE_BIN || 'claude';
}

export function family() {
  return 'anthropic';
}

// The model that produced the verdict. The usage report can list an auxiliary model first (and the answering
// one second), so the requested model is looked up by name; a side model is never taken for the reviewer.
// When the report doesn't list the requested model at all, the CLI answered with another one: the model with
// the most output tokens is named, marked as substituted.
export function answeringModel(requested, usage) {
  const names = Object.keys(usage ?? {});
  if (!names.length) return { model: requested };
  const found = names.find((name) => name === requested)
    ?? names.find((name) => name.startsWith(`${requested}-`) || name.startsWith(`${requested}[`))
    ?? names.find((name) => name.includes(requested));
  if (found) return { model: found };
  const tokens = (name) => Number(usage[name]?.outputTokens) || 0;
  return { model: [...names].sort((left, right) => tokens(right) - tokens(left))[0], substituted: true };
}

export function run(entry, effort, prompt, workdir, settings, env) {
  const bin = binary(env);
  const schema = readFileSync(SCHEMA_FILE, 'utf8');
  const args = ['-p', '--model', entry.model, '--effort', effort, '--no-session-persistence', '--strict-mcp-config', '--tools', 'Read,Grep,Glob', '--permission-mode', 'dontAsk', '--output-format', 'json', '--json-schema', schema];
  const result = spawnSync(bin, args, { input: prompt, cwd: workdir, encoding: 'utf8', env, timeout: settings.timeoutMs ?? settings.timeoutSeconds * 1000, maxBuffer: 64 * 1024 * 1024 });
  const text = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  if (result.error?.code === 'ENOENT') return { unavailable: 'cli-missing' };
  if (result.error?.code === 'ETIMEDOUT' || result.signal === 'SIGTERM') return { unavailable: 'timeout' };
  let wrapper = null;
  try { wrapper = JSON.parse(result.stdout); } catch {}
  if (result.status !== 0 || wrapper?.is_error) return { unavailable: unavailableReason(wrapper?.result ?? text) ?? `error: ${errorTail(wrapper?.result ?? text)}` };
  if (!wrapper) return { invalid: 'output is not JSON' };
  const answered = answeringModel(entry.model, wrapper.modelUsage);
  if (wrapper.structured_output) return { raw: JSON.stringify(wrapper.structured_output), ...answered };
  return { raw: String(wrapper.result ?? ''), ...answered };
}
