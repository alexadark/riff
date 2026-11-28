import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROMPTS = fileURLToPath(new URL('../references/review-prompts/', import.meta.url));
export const SCHEMA_FILE = path.join(PROMPTS, 'output.schema.json');
export const REVIEW_TYPES = ['discovery', 'functional', 'security', 'delivery'];
const SEVERITIES = ['INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
const BLOCKING = new Set(['HIGH', 'CRITICAL']);
const FAMILY = { codex: 'openai', claude: 'anthropic', opencode: 'opencode', commandcode: 'commandcode' };
// CLIs that serve models from many vendors: the family comes from the model ID, not from the CLI.
const MULTI_VENDOR = new Set(['opencode', 'commandcode']);

// The model family of a chain entry: an explicit `family`, else the CLI's family, else (for a CLI that
// serves models from many providers) the vendor named in the model ID.
function familyOf(entry) {
  if (entry.family) return entry.family;
  if (!MULTI_VENDOR.has(entry.via)) return FAMILY[entry.via];
  const name = String(entry.model ?? '').toLowerCase();
  for (const [vendor, family] of [['claude', 'anthropic'], ['gpt', 'openai'], ['deepseek', 'deepseek'], ['qwen', 'qwen'], ['kimi', 'kimi'], ['glm', 'glm'], ['minimax', 'minimax'], ['mistral', 'mistral'], ['llama', 'llama'], ['gemini', 'gemini'], ['grok', 'grok']]) if (name.includes(vendor)) return family;
  return FAMILY[entry.via];
}

export const DEFAULT_REVIEWERS = {
  chain: [
    { via: 'codex', model: 'gpt-6.1-sol' },
    // DeepSeek V4.1 Flash through Command Code, when Codex is out of quota. It reviews a small change in about
    // 30 s but did not finish a 90 KB diff in 20 minutes. The ultrafast deployment did, in one to two minutes,
    // at a much higher plan cost: set it on the chain entry only when that cost is acceptable.
    { via: 'commandcode', model: 'deepseek/deepseek-v4.1-flash' },
  ],
  effort: { default: 'medium', security: 'high', delivery: 'high' },
  timeoutSeconds: 1200,
  // Whole `riff review run` budget per review type, all reviewers of the chain included.
  runTimeoutMinutes: 25,
  // Review round limits per phase and type: from this round the reviewer re-checks the earlier findings
  // instead of reviewing from scratch, and after maxFailedRounds failures `review run` refuses and the
  // phase goes to the human.
  convergenceFromRound: 2,
  maxFailedRounds: 2,
};

export function reviewerConfig(config) {
  const custom = config?.reviewers ?? {};
  return {
    chain: Array.isArray(custom.chain) && custom.chain.length ? custom.chain : DEFAULT_REVIEWERS.chain,
    effort: { ...DEFAULT_REVIEWERS.effort, ...(custom.effort ?? {}) },
    timeoutSeconds: Number(custom.timeoutSeconds) > 0 ? Number(custom.timeoutSeconds) : DEFAULT_REVIEWERS.timeoutSeconds,
    runTimeoutMinutes: Number(custom.runTimeoutMinutes) > 0 ? Number(custom.runTimeoutMinutes) : DEFAULT_REVIEWERS.runTimeoutMinutes,
    convergenceFromRound: Number.isInteger(custom.convergenceFromRound) && custom.convergenceFromRound > 1 ? custom.convergenceFromRound : DEFAULT_REVIEWERS.convergenceFromRound,
    maxFailedRounds: Number.isInteger(custom.maxFailedRounds) && custom.maxFailedRounds > 0 ? custom.maxFailedRounds : DEFAULT_REVIEWERS.maxFailedRounds,
    builderFamily: custom.builderFamily ?? null,
  };
}

// The family of the agent asking for the review, so a same-family reviewer is labeled as such.
export function builderFamily(settings, env = process.env) {
  if (settings.builderFamily) return settings.builderFamily;
  if (env.CLAUDECODE) return 'anthropic';
  if (Object.keys(env).some((key) => key.startsWith('CODEX_') && key !== 'CODEX_HOME')) return 'openai';
  return null;
}

export function buildPrompt(type, context) {
  if (!REVIEW_TYPES.includes(type)) throw new Error(`unknown review type ${type}`);
  return [readFileSync(path.join(PROMPTS, 'shared.md'), 'utf8'), readFileSync(path.join(PROMPTS, `${type}.md`), 'utf8'), '## Context', context].join('\n\n');
}

function binary(via, env) {
  if (via === 'codex') return env.RIFF_REVIEW_CODEX_BIN || 'codex';
  if (via === 'opencode') return env.RIFF_REVIEW_OPENCODE_BIN || 'opencode';
  if (via === 'commandcode') return env.RIFF_REVIEW_COMMANDCODE_BIN || 'commandcode';
  return env.RIFF_REVIEW_CLAUDE_BIN || 'claude';
}

// Child CLIs must not believe they run inside the calling host session.
function childEnv(env) {
  const copy = { ...env };
  for (const key of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT']) delete copy[key];
  return copy;
}

function version(bin, env) {
  const result = spawnSync(bin, ['--version'], { encoding: 'utf8', env, timeout: 30000 });
  if (result.error || result.status !== 0) return null;
  return (result.stdout || '').trim().split('\n')[0] || null;
}

// Only a reviewer that could not run is skipped. A negative review is a result, never a reason to move on.
export function unavailableReason(text) {
  const value = String(text ?? '');
  if (/not logged in|please run \/login|codex login|unauthori[sz]ed|\b401\b|authentication/i.test(value)) return 'not-logged-in';
  if (/usage limit|rate.?limit|quota|\b429\b|too many requests|credit balance|insufficient (?:balance|credits?|funds)|payment required|\b402\b/i.test(value)) return 'quota';
  if (/model.{0,80}(not (found|supported|available|exist)|does not exist|unknown|unavailable|not included)|model_not_found|invalid model|unknown model/i.test(value)) return 'model-unavailable';
  return null;
}

// The Codex sandbox (bubblewrap, Landlock, seccomp) failed to start, so the reviewer could not read a single
// file: whatever verdict it returns is not a review. Example: "bwrap: loopback: Failed RTM_NEWADDR".
export function sandboxFailure(text) {
  const value = String(text ?? '');
  return /bwrap: [^\n]*(?:RTM_NEWADDR|RTM_NEWLINK|loopback|Operation not permitted|No permissions|Failed to|Can't|setting up uid map)/i.test(value)
    || /(?:sandbox|landlock|seccomp)[^\n]{0,60}(?:failed to (?:start|initiali[sz]e|apply|create)|could not be (?:started|applied)|is not supported on this)/i.test(value);
}

function errorTail(text) {
  return String(text ?? '').split('\n').map((line) => line.trim()).filter(Boolean).slice(-3).join(' | ').slice(0, 300);
}

function runCodex(entry, effort, prompt, root, settings, env) {
  const bin = binary('codex', env);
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

function runClaude(entry, effort, prompt, root, settings, env) {
  const bin = binary('claude', env);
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

// The last JSON object in a model's free text: the whole text, a fenced block, or the outermost braces.
function extractJson(text) {
  const value = String(text ?? '').trim();
  const fenced = [...value.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((match) => match[1].trim());
  for (const candidate of [value, ...fenced.reverse(), value.slice(value.indexOf('{'), value.lastIndexOf('}') + 1)]) {
    try { JSON.parse(candidate); return candidate; } catch {}
  }
  return value;
}

// For a CLI without an output schema flag: the schema goes into the prompt.
function schemaPrompt(prompt, schema) {
  return `${prompt}\n\n## Output\n\nYou are read-only: you can read, list and search files, nothing else. When the review is done, answer with one JSON object that matches this JSON Schema and nothing else (no prose, no code fence):\n\n${schema}`;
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
function runOpencode(entry, effort, prompt, root, settings, env) {
  const bin = binary('opencode', env);
  const schema = readFileSync(SCHEMA_FILE, 'utf8');
  const model = entry.variant ? `${entry.model}#${entry.variant}` : entry.model;
  const args = ['run', '--standalone', '-m', model, '--agent', OPENCODE_REVIEW_AGENT, '--format', 'json', '--archived'];
  const input = schemaPrompt(prompt, schema);
  const result = spawnSync(bin, args, { input, cwd: root, encoding: 'utf8', env: opencodeEnv(env), timeout: settings.timeoutMs ?? settings.timeoutSeconds * 1000, maxBuffer: 64 * 1024 * 1024 });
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

// Command Code in print mode with plan permissions can read and search files and nothing else: it withholds
// the shell tool and refuses writes. Text output is the final message alone; the JSON event stream repeats
// the session state on every event and grows too fast for a long review. Effort names depend on the model
// (DeepSeek takes off, low, high, max), so only an explicit `effort` on the chain entry is passed.
function runCommandcode(entry, effort, prompt, root, settings, env) {
  const bin = binary('commandcode', env);
  const schema = readFileSync(SCHEMA_FILE, 'utf8');
  const args = ['-p', '--permission-mode', 'plan', '--trust', '--skip-onboarding', '--no-session', '--no-skills', '--safe-mode', '--no-auto-update', '-m', entry.model, ...(entry.effort ? ['--effort', entry.effort] : [])];
  const result = spawnSync(bin, args, { input: schemaPrompt(prompt, schema), cwd: root, encoding: 'utf8', env, timeout: settings.timeoutMs ?? settings.timeoutSeconds * 1000, maxBuffer: 64 * 1024 * 1024 });
  const text = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  if (result.error?.code === 'ENOENT') return { unavailable: 'cli-missing' };
  if (result.error?.code === 'ETIMEDOUT' || result.signal === 'SIGTERM') return { unavailable: 'timeout' };
  if (result.status !== 0) return { unavailable: unavailableReason(text) ?? `error: ${errorTail(text)}` };
  if (!String(result.stdout ?? '').trim()) return { invalid: 'no output message' };
  return { raw: extractJson(result.stdout), model: entry.model };
}

export function parseVerdict(raw) {
  let value;
  try { value = JSON.parse(raw); } catch { return { error: 'output is not JSON' }; }
  if (!value || !['pass', 'fail'].includes(value.status) || typeof value.summary !== 'string' || !Array.isArray(value.evidence) || !Array.isArray(value.findings)) return { error: 'output does not match the review schema' };
  const evidence = value.evidence.map(String).map((item) => item.trim()).filter(Boolean);
  if (!evidence.length) return { error: 'review lists no inspected evidence' };
  const findings = value.findings.map((finding) => ({ ...finding, severity: String(finding?.severity ?? '').toUpperCase() }));
  if (findings.some((finding) => !SEVERITIES.includes(finding.severity) || !String(finding.title ?? '').trim())) return { error: 'finding without valid severity or title' };
  // The status follows the findings alone: a blocking finding fails, anything else passes.
  const status = findings.some((finding) => BLOCKING.has(finding.severity)) ? 'fail' : 'pass';
  return { verdict: { status, summary: value.summary.trim(), evidence, findings } };
}

// A reviewer needs at least this much of the run budget left to be worth starting.
const MIN_REVIEWER_MS = 30_000;

export function runReviewChain({ type, prompt, root, config, env = process.env, deadline = null }) {
  const settings = reviewerConfig(config);
  const effort = settings.effort[type] ?? settings.effort.default;
  const family = builderFamily(settings, env);
  const skipped = [];
  const childEnvironment = childEnv(env);
  for (const entry of settings.chain) {
    if (!FAMILY[entry.via]) { skipped.push({ id: `${entry.via}:${entry.model}`, reason: 'unsupported-via' }); continue; }
    // opencode and Command Code take no effort from the review type: the ID names the variant or effort the
    // chain entry set, or "default".
    const label = { opencode: entry.variant ?? 'default', commandcode: entry.effort ?? 'default' }[entry.via] ?? effort;
    const id = `${entry.via}:${entry.model}@${label}`;
    const runner = { codex: runCodex, claude: runClaude, opencode: runOpencode, commandcode: runCommandcode }[entry.via];
    const attempt = () => {
      const remaining = deadline ? deadline - Date.now() : Infinity;
      if (remaining < MIN_REVIEWER_MS) return { unavailable: 'run-timeout' };
      const timeoutMs = Math.min(settings.timeoutSeconds * 1000, remaining);
      const outcome = runner(entry, effort, prompt, root, { ...settings, timeoutMs }, childEnvironment);
      if (outcome.unavailable) return outcome;
      const parsed = outcome.invalid ? { error: outcome.invalid } : parseVerdict(outcome.raw);
      return parsed.error ? { invalid: parsed.error } : { ...outcome, verdict: parsed.verdict };
    };
    // One retry for malformed output, then the reviewer counts as unavailable.
    let outcome = attempt();
    if (outcome.invalid) outcome = attempt();
    if (outcome.invalid) outcome = { unavailable: `invalid-output: ${outcome.invalid}` };
    if (outcome.unavailable) { skipped.push({ id, reason: outcome.unavailable }); continue; }
    const reviewerFamily = familyOf(entry);
    return {
      verdict: outcome.verdict,
      reviewer: {
        id: outcome.model && outcome.model !== entry.model ? `${entry.via}:${outcome.model}@${label}` : id,
        independent: true,
        family: reviewerFamily,
        sameFamily: family ? family === reviewerFamily : null,
        cli: version(binary(entry.via, childEnvironment), childEnvironment),
        skipped,
      },
    };
  }
  const error = new Error(`no reviewer in the chain could run: ${skipped.map((item) => `${item.id} (${item.reason})`).join(', ')}`);
  error.skipped = skipped;
  throw error;
}

export function toArtifact({ candidate, type, verdict, reviewer, runAt }) {
  return { version: 1, candidate, type, status: verdict.status, summary: verdict.summary, reviewer, evidence: verdict.evidence, findings: verdict.findings, reviewedBy: 'riff review run', runAt };
}

// Cheap presence check for doctor: no model is called.
export function reviewerAvailability(config, env = process.env) {
  const settings = reviewerConfig(config);
  const vias = [...new Set(settings.chain.map((entry) => entry.via))];
  return vias.map((via) => {
    const bin = binary(via, env);
    const cli = FAMILY[via] ? version(bin, childEnv(env)) : null;
    const loggedIn = !cli || via !== 'codex' || spawnSync(bin, ['login', 'status'], { encoding: 'utf8', env: childEnv(env), timeout: 30000 }).status === 0;
    const models = settings.chain.filter((entry) => entry.via === via).map((entry) => entry.model).join(', ');
    return { via, ok: Boolean(cli) && loggedIn, detail: `${cli ?? 'CLI not found'}${loggedIn ? '' : ', not logged in'} (${models})` };
  });
}
