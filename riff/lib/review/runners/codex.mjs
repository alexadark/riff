import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SCHEMA_FILE, errorTail, unavailableReason } from '../output.mjs';

export function binary(env) {
  return env.RIFF_REVIEW_CODEX_BIN || 'codex';
}

export function family() {
  return 'openai';
}

// Doctor only: the CLI answers but may not be logged in.
export function loggedIn(bin, env) {
  return spawnSync(bin, ['login', 'status'], { encoding: 'utf8', env, timeout: 30000 }).status === 0;
}

// The Codex sandbox (bubblewrap, Landlock, seccomp) failed to start, so the reviewer could not read a single
// file: whatever verdict it returns is not a review. Example: "bwrap: loopback: Failed RTM_NEWADDR".
export function sandboxFailure(text) {
  const value = String(text ?? '');
  return /bwrap: [^\n]*(?:RTM_NEWADDR|RTM_NEWLINK|loopback|Operation not permitted|No permissions|Failed to|Can't|setting up uid map)/i.test(value)
    || /(?:sandbox|landlock|seccomp)[^\n]{0,60}(?:failed to (?:start|initiali[sz]e|apply|create)|could not be (?:started|applied)|is not supported on this)/i.test(value);
}

export function run(entry, effort, prompt, root, settings, env) {
  const bin = binary(env);
  const dir = mkdtempSync(path.join(tmpdir(), 'riff-review-'));
  const out = path.join(dir, 'last-message.json');
  try {
    const args = ['exec', '--ignore-user-config', '-m', entry.model, '-c', `model_reasoning_effort=${effort}`, '-s', 'read-only', '--ephemeral', '--skip-git-repo-check', '--output-schema', SCHEMA_FILE, '-o', out, '-C', root, '-'];
    const result = spawnSync(bin, args, { input: prompt, encoding: 'utf8', env, timeout: settings.timeoutMs ?? settings.timeoutSeconds * 1000, maxBuffer: 64 * 1024 * 1024 });
    const text = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (result.error?.code === 'ENOENT') return { unavailable: 'cli-missing' };
    if (result.error?.code === 'ETIMEDOUT' || result.signal === 'SIGTERM') return { unavailable: 'timeout' };
    if (sandboxFailure(text)) return { unavailable: `sandbox-unavailable: ${errorTail(text.split('\n').filter((line) => sandboxFailure(line)).join('\n'))}` };
    if (result.status !== 0) return { unavailable: unavailableReason(text) ?? `error: ${errorTail(text)}` };
    if (!existsSync(out)) return { invalid: 'no output message' };
    return { raw: readFileSync(out, 'utf8'), model: entry.model };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
