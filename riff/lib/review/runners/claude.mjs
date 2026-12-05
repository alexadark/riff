import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { SCHEMA_FILE, errorTail, unavailableReason } from '../output.mjs';

export function binary(env) {
  return env.RIFF_REVIEW_CLAUDE_BIN || 'claude';
}

export function run(entry, effort, prompt, root, settings, env) {
  const bin = binary(env);
  const schema = readFileSync(SCHEMA_FILE, 'utf8');
  const args = ['-p', '--model', entry.model, '--effort', effort, '--no-session-persistence', '--strict-mcp-config', '--tools', 'Read,Grep,Glob', '--permission-mode', 'dontAsk', '--output-format', 'json', '--json-schema', schema];
  const result = spawnSync(bin, args, { input: prompt, cwd: root, encoding: 'utf8', env, timeout: settings.timeoutMs ?? settings.timeoutSeconds * 1000, maxBuffer: 64 * 1024 * 1024 });
  const text = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  if (result.error?.code === 'ENOENT') return { unavailable: 'cli-missing' };
  if (result.error?.code === 'ETIMEDOUT' || result.signal === 'SIGTERM') return { unavailable: 'timeout' };
  let wrapper = null;
  try { wrapper = JSON.parse(result.stdout); } catch {}
  if (result.status !== 0 || wrapper?.is_error) return { unavailable: unavailableReason(wrapper?.result ?? text) ?? `error: ${errorTail(wrapper?.result ?? text)}` };
  if (!wrapper) return { invalid: 'output is not JSON' };
  const model = Object.keys(wrapper.modelUsage ?? {})[0] ?? entry.model;
  if (wrapper.structured_output) return { raw: JSON.stringify(wrapper.structured_output), model };
  return { raw: String(wrapper.result ?? ''), model };
}
