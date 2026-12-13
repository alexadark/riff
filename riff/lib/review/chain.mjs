import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { riffVersion, sha } from '../core/cli.mjs';
import { stateDirFor } from '../core/paths.mjs';
import { loadCatalog } from '../model-advice.mjs';
import { noteReview, noteReviewerTimeout, openRunQuietly } from '../run.mjs';
import { ARTIFACT_FIELDS, artifactProfile } from './artifact.mjs';
import { parseVerdict } from './output.mjs';
import { bridgeBinary, canonicalFamily, runnerFor } from './runners/index.mjs';

// Reviewer profiles, skips and budgets. Which reviewer judges which review type is data: `reviewers.roles`
// of the project configuration, else its older `reviewers.chain`, else the defaults of the catalog file
// (riff/references/model-profiles.json). See riff/references/reviewers.md.

export const DEFAULT_REVIEWERS = {
  effort: { default: 'medium', security: 'high', delivery: 'high' },
  timeoutSeconds: 1200,
  // Whole `riff review run` budget per review type, all reviewers of the list included.
  runTimeoutMinutes: 25,
  // Review round limits per phase and type: from this round the reviewer re-checks the earlier findings
  // instead of reviewing from scratch, and after maxFailedRounds failures `review run` refuses and the
  // phase goes to the human.
  convergenceFromRound: 2,
  maxFailedRounds: 2,
};

let catalogRoles = null;

// The default profiles per review type, read from the catalog the first time they are needed.
function defaultRoles() {
  catalogRoles ??= loadCatalog().reviewers?.roles ?? {};
  return catalogRoles;
}

const list = (value) => (Array.isArray(value) && value.length ? value : null);

export function reviewerConfig(config) {
  const custom = config?.reviewers ?? {};
  const roles = custom.roles && typeof custom.roles === 'object' && !Array.isArray(custom.roles) ? custom.roles : {};
  const budget = custom.budget && typeof custom.budget === 'object' && !Array.isArray(custom.budget) ? custom.budget : {};
  return {
    roles,
    chain: list(custom.chain),
    budget,
    effort: { ...DEFAULT_REVIEWERS.effort, ...(custom.effort ?? {}) },
    timeoutSeconds: Number(custom.timeoutSeconds) > 0 ? Number(custom.timeoutSeconds) : DEFAULT_REVIEWERS.timeoutSeconds,
    runTimeoutMinutes: Number(custom.runTimeoutMinutes) > 0 ? Number(custom.runTimeoutMinutes) : DEFAULT_REVIEWERS.runTimeoutMinutes,
    convergenceFromRound: Number.isInteger(custom.convergenceFromRound) && custom.convergenceFromRound > 1 ? custom.convergenceFromRound : DEFAULT_REVIEWERS.convergenceFromRound,
    maxFailedRounds: Number.isInteger(custom.maxFailedRounds) && custom.maxFailedRounds > 0 ? custom.maxFailedRounds : DEFAULT_REVIEWERS.maxFailedRounds,
    builderFamily: custom.builderFamily ?? null,
    // When true, a reviewer of the builder's own family is skipped (reason `same-family`) instead of reviewing.
    requireCrossFamily: custom.requireCrossFamily === true,
  };
}

// The ordered profiles of one review type: its role entry, else the older single chain, else the catalog default.
export function profilesFor(settings, type) {
  return list(settings.roles[type]) ?? settings.chain ?? list(defaultRoles()[type]) ?? [];
}

// Every profile some review type can use, once each, for doctor.
function allProfiles(settings) {
  const types = new Set([...Object.keys(defaultRoles()), ...Object.keys(settings.roles)]);
  const seen = new Map();
  for (const type of types) for (const entry of profilesFor(settings, type)) seen.set(profileKey(entry), entry);
  return [...seen.values()];
}

// Budgets, skips and counts are keyed by `<via>:<model>`.
export function profileKey(entry) {
  return `${entry.via}:${entry.model}`;
}

// The family of the agent asking for the review, so a same-family reviewer is labeled as such.
// The family is the vendor's (runners/families.mjs): every spelling of one vendor names the same family.
export function builderFamily(settings, env = process.env) {
  if (settings.builderFamily) return canonicalFamily(settings.builderFamily);
  if (env.CLAUDECODE) return 'anthropic';
  if (Object.keys(env).some((key) => key.startsWith('CODEX_') && key !== 'CODEX_HOME')) return 'openai';
  return null;
}

// The family of a reviewer profile: the one it declares, else the one its runner reads from the model.
export function reviewerFamily(entry, runner) {
  return canonicalFamily(entry.family ?? runner?.family(entry) ?? null);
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

function cliVersion(runner, entry, env) {
  return runner.cliVersion ? runner.cliVersion(entry) : version(runner.binary(env), env);
}

// A budget entry: `{ max, per: "run" }` or `{ max, per: "since", since: "YYYY-MM-DD" }`. Anything else is
// reported by doctor and ignored.
export function budgetError(budget) {
  if (!Number.isInteger(budget?.max) || budget.max < 0) return 'max must be a whole number of reviews';
  if (budget.per === 'run') return null;
  if (budget.per === 'since') return Number.isNaN(Date.parse(budget.since)) ? 'per since needs a since date' : null;
  return 'per must be run or since';
}

// Reviews of a profile recorded since a date: the artifacts `riff review run` wrote, whatever their verdict.
function reviewsSince(root, profile, since) {
  const directory = path.join(root, stateDirFor(root), 'reviews');
  if (!existsSync(directory)) return 0;
  const from = Date.parse(since);
  let count = 0;
  for (const name of readdirSync(directory).filter((file) => file.endsWith('.json'))) {
    let artifact;
    try { artifact = JSON.parse(readFileSync(path.join(directory, name), 'utf8')); } catch { continue; }
    if (artifact?.reviewedBy === 'riff review run' && Date.parse(artifact.runAt) >= from && artifactProfile(artifact) === profile) count += 1;
  }
  return count;
}

// What is left of a profile's budget: null when it has none, none valid, or a per-run budget while no run is open.
export function budgetStatus(root, settings, profile, run) {
  const budget = settings.budget[profile];
  if (budget === undefined || budgetError(budget)) return null;
  if (budget.per === 'run') {
    if (!run) return null;
    const used = run.review_counts?.[profile] ?? 0;
    return { ...budget, used, left: Math.max(0, budget.max - used), run: run.id };
  }
  const used = reviewsSince(root, profile, budget.since);
  return { ...budget, used, left: Math.max(0, budget.max - used) };
}

// A reviewer needs at least this much of the run budget left to be worth starting.
const MIN_REVIEWER_MS = 30_000;

// `root` is the project, where budgets and counts are read and written; `workdir` is the folder the reviewer reads,
// the project itself or the snapshot of a detached review (review/snapshot.mjs). `beforeCall`, optional, is called
// before each reviewer invocation, the retry of a malformed answer included: a string it returns is the reason the
// invocation doesn't happen and the reviewer counts as unavailable. Without it, nothing changes.
export function runReviewChain({ type, prompt, root, workdir = root, config, env = process.env, deadline = null, beforeCall = null }) {
  const settings = reviewerConfig(config);
  const typeEffort = settings.effort[type] ?? settings.effort.default;
  const family = builderFamily(settings, env);
  // `skipped` keeps the shape earlier results printed ({ id, reason }); `skips` is the artifact's list.
  const skipped = [];
  const skips = [];
  const childEnvironment = childEnv(env);
  for (const entry of profilesFor(settings, type)) {
    const runner = runnerFor(entry.via);
    const effort = entry.effort ?? typeEffort;
    const profile = profileKey(entry);
    const label = runner?.label ? runner.label(entry) : effort;
    const id = `${profile}@${label}`;
    const skip = (reason, detail = null) => {
      skipped.push({ id, reason: detail ?? reason });
      skips.push({ profile, reason, ...(detail ? { detail } : {}) });
    };
    if (!runner) { skip('unavailable', 'unsupported-via'); continue; }
    const invalid = runner.profileError?.(entry);
    if (invalid) { skip('unavailable', invalid); continue; }
    const ownFamily = reviewerFamily(entry, runner);
    // An unknown builder family can't be compared: the reviewer runs and the artifact says sameFamily null.
    if (settings.requireCrossFamily && family && ownFamily === family) { skip('same-family', `same-family: ${family}`); continue; }
    // A review asked while no run is open skips nothing for an earlier timeout, and per-run budgets don't apply.
    const run = openRunQuietly(root);
    if (run?.skipped_reviewers?.[profile]) { skip(run.skipped_reviewers[profile]); continue; }
    const budget = budgetStatus(root, settings, profile, run);
    if (budget && budget.left <= 0) { skip('budget'); continue; }
    const timeoutSeconds = Number(entry.timeoutSeconds) > 0 ? Number(entry.timeoutSeconds) : settings.timeoutSeconds;
    const attempt = () => {
      const remaining = deadline ? deadline - Date.now() : Infinity;
      if (remaining < MIN_REVIEWER_MS) return { unavailable: 'run-timeout' };
      const refused = beforeCall?.(profile);
      if (refused) return { unavailable: refused };
      const timeoutMs = Math.min(timeoutSeconds * 1000, remaining);
      const outcome = runner.run(entry, effort, prompt, workdir, { ...settings, timeoutSeconds, timeoutMs }, childEnvironment);
      if (outcome.unavailable) return outcome;
      const parsed = outcome.invalid ? { error: outcome.invalid } : parseVerdict(outcome.raw);
      return parsed.error ? { invalid: parsed.error } : { ...outcome, verdict: parsed.verdict };
    };
    // One retry for malformed output, then the reviewer counts as unavailable.
    let outcome = attempt();
    if (outcome.invalid) outcome = attempt();
    if (outcome.invalid) outcome = { unavailable: `invalid-output: ${outcome.invalid}` };
    if (outcome.unavailable) {
      if (outcome.unavailable === 'timeout' && run) noteReviewerTimeout(root, profile);
      skip('unavailable', outcome.unavailable);
      continue;
    }
    if (run) noteReview(root, profile);
    const cli = cliVersion(runner, entry, childEnvironment);
    const reviewer = {
      // The ID names the requested model unless the CLI reports that another one answered.
      id: outcome.substituted ? `${entry.via}:${outcome.model}@${label}` : id,
      independent: true,
      family: ownFamily,
      sameFamily: family ? family === ownFamily : null,
      cli,
      skipped,
      model: outcome.model ?? entry.model,
      requested_model: entry.model,
      cli_version: cli,
      route: runner.declared ? 'declared' : 'bridge',
    };
    reviewer[ARTIFACT_FIELDS] = { prompt_sha256: sha(prompt), riff_version: riffVersion(), skipped: skips };
    return { verdict: outcome.verdict, reviewer };
  }
  const error = new Error(`no reviewer in the chain could run: ${skipped.map((item) => `${item.id} (${item.reason})`).join(', ')}`);
  error.skipped = skipped;
  throw error;
}

// A declared command is found without running it: an existing file, or a name on the PATH.
function commandFound(name, env) {
  if (name.includes('/')) return existsSync(name);
  return String(env.PATH ?? '').split(path.delimiter).filter(Boolean).some((dir) => existsSync(path.join(dir, name)));
}

// Cheap presence check for doctor: no model is called and no declared command is started.
export function reviewerAvailability(config, env = process.env) {
  const settings = reviewerConfig(config);
  const profiles = allProfiles(settings);
  const vias = [...new Set(profiles.map((entry) => entry.via))];
  return vias.map((via) => {
    const entries = profiles.filter((entry) => entry.via === via);
    const models = entries.map((entry) => entry.model).join(', ');
    const runner = runnerFor(via);
    if (runner?.declared) {
      const problems = entries.map((entry) => runner.profileError(entry) ?? (commandFound(entry.argv[0], env) ? null : `${entry.argv[0]} not found`)).filter(Boolean);
      return { via, ok: !problems.length, detail: `${problems.length ? problems.join('; ') : 'declared command found'} (${models})` };
    }
    const bin = bridgeBinary(via, env);
    const cli = runner ? version(bin, childEnv(env)) : null;
    const loggedIn = !cli || !runner.loggedIn || runner.loggedIn(bin, childEnv(env));
    return { via, ok: Boolean(cli) && loggedIn, detail: `${cli ?? 'CLI not found'}${loggedIn ? '' : ', not logged in'} (${models})` };
  });
}
