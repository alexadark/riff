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

// What a sandbox that cannot start prints. Example: "bwrap: loopback: Failed RTM_NEWADDR".
const SANDBOX_ERROR = /bwrap: .*(?:RTM_NEWADDR|RTM_NEWLINK|loopback|Operation not permitted|No permissions|Failed to|Can't|setting up uid map)|(?:sandbox|landlock|seccomp).{0,60}(?:failed to (?:start|initiali[sz]e|apply|create)|could not be (?:started|applied)|is not supported on this)/i;

// `codex exec --json` prints one event per line of standard output. What the reviewer read and wrote is inside
// events: the output of each command it ran, its messages. What the Codex process says itself is its standard
// error, its error events and any line that isn't an event.
function transcript(stdout, stderr) {
  const commands = [];
  const own = [String(stderr ?? '')];
  for (const line of String(stdout ?? '').split('\n')) {
    if (!line.trim()) continue;
    let event = null;
    try { event = JSON.parse(line); } catch {}
    if (!event || typeof event !== 'object') { own.push(line); continue; }
    const item = event.item ?? {};
    if (event.type === 'item.completed' && item.type === 'command_execution') commands.push({ succeeded: item.exit_code === 0, output: String(item.aggregated_output ?? '') });
    else if (item.type === 'error') own.push(String(item.message ?? ''));
    else if (event.type === 'error' || event.type === 'turn.failed') own.push(String(event.message ?? event.error?.message ?? ''));
  }
  return { commands, own: own.join('\n') };
}

const sandboxLines = (text) => text.split('\n').filter((line) => SANDBOX_ERROR.test(line));

// The Codex sandbox (bubblewrap, Landlock, seccomp) failed to start, so the reviewer could not read a single
// file: whatever verdict it returns is not a review. Returns the lines that say so, or null. The failure is
// real when Codex reports it itself, or when it is the output of a failed command and no command of the run
// succeeded. A reviewer that read a file quoting such a line ran a command that succeeded: that is not a failure.
export function sandboxFailure(stdout, stderr) {
  const { commands, own } = transcript(stdout, stderr);
  const said = sandboxLines(own);
  if (said.length) return said.join('\n');
  if (commands.some((command) => command.succeeded)) return null;
  const failed = commands.filter((command) => !command.succeeded).flatMap((command) => sandboxLines(command.output));
  return failed.length ? failed.join('\n') : null;
}

export function run(entry, effort, prompt, workdir, settings, env) {
  const bin = binary(env);
  const dir = mkdtempSync(path.join(tmpdir(), 'riff-review-'));
  const out = path.join(dir, 'last-message.json');
  try {
    const args = ['exec', '--ignore-user-config', '-m', entry.model, '-c', `model_reasoning_effort=${effort}`, '-s', 'read-only', '--ephemeral', '--skip-git-repo-check', '--json', '--output-schema', SCHEMA_FILE, '-o', out, '-C', workdir, '-'];
    const result = spawnSync(bin, args, { input: prompt, encoding: 'utf8', env, timeout: settings.timeoutMs ?? settings.timeoutSeconds * 1000, maxBuffer: 64 * 1024 * 1024 });
    if (result.error?.code === 'ENOENT') return { unavailable: 'cli-missing' };
    if (result.error?.code === 'ETIMEDOUT' || result.signal === 'SIGTERM') return { unavailable: 'timeout' };
    const sandbox = sandboxFailure(result.stdout, result.stderr);
    if (sandbox) return { unavailable: `sandbox-unavailable: ${errorTail(sandbox)}` };
    if (result.status !== 0) {
      // Why Codex stopped is what it says itself, not a file the reviewer printed.
      const said = transcript(result.stdout, result.stderr).own;
      const text = said.trim() ? said : `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      return { unavailable: unavailableReason(text) ?? `error: ${errorTail(text)}` };
    }
    if (!existsSync(out)) return { invalid: 'no output message' };
    return { raw: readFileSync(out, 'utf8'), model: entry.model };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
