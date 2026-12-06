import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { SCHEMA_FILE, errorTail, extractJson, unavailableReason } from '../output.mjs';

// A declared reviewer (`via: command`): any program named in the project configuration. It is started without
// a shell, in the folder the review reads (the project root, or the snapshot of a detached review), with the
// prompt on standard input; its verdict is the last JSON object of its standard output, in the review output schema. RIFF doesn't sandbox it: see riff/references/reviewers.md.
export const declared = true;

export function family(entry) {
  return entry.family;
}

// A declared profile needs an argument list, a family and a model label; anything else is not runnable.
export function profileError(entry) {
  if (!Array.isArray(entry.argv) || !entry.argv.length || entry.argv.some((arg) => typeof arg !== 'string' || !arg)) return 'invalid-profile: argv must be a nonempty list of strings';
  if (typeof entry.family !== 'string' || !entry.family.trim()) return 'invalid-profile: family is required';
  if (typeof entry.model !== 'string' || !entry.model.trim()) return 'invalid-profile: model label is required';
  return null;
}

// RIFF never starts the declared program only to ask its version: the profile may declare it as `cliVersion`.
export function cliVersion(entry) {
  return typeof entry.cliVersion === 'string' && entry.cliVersion.trim() ? entry.cliVersion.trim() : null;
}

export function run(entry, effort, prompt, workdir, settings, env) {
  const schema = readFileSync(SCHEMA_FILE, 'utf8');
  const input = `${prompt}\n\n## Output\n\nYou are read-only: read, list and search files, change nothing. When the review is done, answer with one JSON object that matches this JSON Schema and nothing else (no prose, no code fence):\n\n${schema}`;
  const result = spawnSync(entry.argv[0], entry.argv.slice(1), {
    input, cwd: workdir, encoding: 'utf8', shell: false, maxBuffer: 64 * 1024 * 1024,
    env: { ...env, RIFF_REVIEW_SCHEMA_FILE: SCHEMA_FILE, RIFF_REVIEW_EFFORT: effort, RIFF_REVIEW_MODEL: entry.model },
    timeout: settings.timeoutMs ?? settings.timeoutSeconds * 1000,
  });
  const text = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  if (result.error?.code === 'ENOENT' || result.error?.code === 'EACCES') return { unavailable: 'cli-missing' };
  if (result.error?.code === 'ETIMEDOUT' || result.signal === 'SIGTERM') return { unavailable: 'timeout' };
  if (result.error || result.status !== 0) return { unavailable: unavailableReason(text) ?? `error: ${errorTail(result.error?.message ?? text)}` };
  if (!String(result.stdout ?? '').trim()) return { invalid: 'no output message' };
  return { raw: extractJson(result.stdout), model: entry.model };
}
