import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { SCHEMA_FILE, errorTail, extractJson, unavailableReason } from '../output.mjs';
import { canonicalFamily } from './families.mjs';

export function binary(env) {
  return env.RIFF_REVIEW_OPENCODE_BIN || 'opencode';
}

// opencode serves models from many providers: the family is the company that trains the model, read from the model
// name after its provider prefix (`venice/deepseek-v4-1-flash` is deepseek), else from a prefix that names the vendor
// (`anthropic/...`). A model no part of which names a known vendor stays the `opencode` family.
export function family(entry) {
  const parts = String(entry.model ?? '').toLowerCase().split('/').filter(Boolean);
  for (const part of [...parts].reverse()) {
    const known = canonicalFamily(part);
    if (known && known !== part) return known;
    if (['anthropic', 'openai', 'google', 'deepseek', 'mistral'].includes(part)) return part;
  }
  return 'opencode';
}

// opencode takes no effort setting: the reviewer ID names the variant it ran with, or "default".
export function label(entry) {
  return entry.variant ?? 'default';
}

// opencode's built-in "plan" agent only denies edits: its shell tool stays allowed, even without --auto. The
// review runs a dedicated agent instead, defined inline, that can only read, list and search files (secrets
// excluded). The inline config only applies to a private server (--standalone), not the background service.
const OPENCODE_REVIEW_AGENT = 'riff-review';
const OPENCODE_REVIEW_PERMISSION = {
  '*': 'deny',
  read: { '*': 'allow', '*.env': 'deny', '*.env.*': 'deny', '*.env.example': 'allow' },
  grep: 'allow', glob: 'allow', list: 'allow',
};

function opencodeEnv(env) {
  let config = {};
  try { config = JSON.parse(env.OPENCODE_CONFIG_CONTENT || '{}') ?? {}; } catch {}
  const agent = { mode: 'primary', description: 'RIFF read-only reviewer', permission: OPENCODE_REVIEW_PERMISSION };
  return { ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config, agent: { ...(config.agent ?? {}), [OPENCODE_REVIEW_AGENT]: agent } }) };
}

// opencode has no output schema flag: the schema goes into the prompt and the verdict is the last text part
// of the JSON event stream.
export function run(entry, effort, prompt, workdir, settings, env) {
  const bin = binary(env);
  const schema = readFileSync(SCHEMA_FILE, 'utf8');
  const model = entry.variant ? `${entry.model}#${entry.variant}` : entry.model;
  const args = ['run', '--standalone', '-m', model, '--agent', OPENCODE_REVIEW_AGENT, '--format', 'json', '--archived'];
  const input = `${prompt}\n\n## Output\n\nYou are read-only: you can read, list and search files, nothing else. When the review is done, answer with one JSON object that matches this JSON Schema and nothing else (no prose, no code fence):\n\n${schema}`;
  const result = spawnSync(bin, args, { input, cwd: workdir, encoding: 'utf8', env: opencodeEnv(env), timeout: settings.timeoutMs ?? settings.timeoutSeconds * 1000, maxBuffer: 64 * 1024 * 1024 });
  const text = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  if (result.error?.code === 'ENOENT') return { unavailable: 'cli-missing' };
  if (result.error?.code === 'ETIMEDOUT' || result.signal === 'SIGTERM') return { unavailable: 'timeout' };
  const events = String(result.stdout ?? '').split('\n').map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
  const failure = events.find((event) => event.type === 'error');
  if (result.status !== 0 || failure) {
    const detail = failure ? JSON.stringify(failure.error ?? failure) : text;
    return { unavailable: unavailableReason(detail) ?? `error: ${errorTail(detail)}` };
  }
  const texts = events.filter((event) => event.type === 'text' && typeof event.part?.text === 'string').map((event) => event.part.text);
  if (!texts.length) return { invalid: 'no output message' };
  return { raw: extractJson(texts[texts.length - 1]), model: entry.model };
}
