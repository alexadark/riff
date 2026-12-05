import { spawnSync } from 'node:child_process';
import { parseVerdict } from './output.mjs';
import * as claude from './runners/claude.mjs';
import * as codex from './runners/codex.mjs';
import * as opencode from './runners/opencode.mjs';

const FAMILY = { codex: 'openai', claude: 'anthropic', opencode: 'opencode' };

// The model family of a chain entry: an explicit `family`, else the CLI's family, else (for opencode,
// which serves models from many providers) the vendor named in the model ID.
function familyOf(entry) {
  if (entry.family) return entry.family;
  if (entry.via !== 'opencode') return FAMILY[entry.via];
  const name = String(entry.model ?? '').toLowerCase();
  for (const vendor of ['deepseek', 'qwen', 'kimi', 'glm', 'mistral', 'llama', 'gemini', 'grok']) if (name.includes(vendor)) return vendor;
  return 'opencode';
}

export const DEFAULT_REVIEWERS = {
  chain: [
    { via: 'codex', model: 'gpt-6.1-sol' },
    // DeepSeek V4.1 Flash through opencode (provider "venice" in the opencode config), when Codex is out of quota.
    { via: 'opencode', model: 'venice/deepseek-v4-1-flash' },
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

// The CLI binary of a chain entry; any other `via` resolves to the Claude binary, as it always did.
function binary(via, env) {
  return ({ codex, opencode }[via] ?? claude).binary(env);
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
    // opencode takes no effort setting: its ID names the variant it ran with, or "default".
    const label = entry.via === 'opencode' ? entry.variant ?? 'default' : effort;
    const id = `${entry.via}:${entry.model}@${label}`;
    const runner = { codex: codex.run, claude: claude.run, opencode: opencode.run }[entry.via];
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
