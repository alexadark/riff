#!/usr/bin/env node
// One real run on a second host (P-026, a verify_later item of that phase): a two-phase fixture driven with
// `riff next --json` in a project installed for an installed host other than the one whose session runs this
// command, with that host's session environment, and real reviews by the reviewer CLIs RIFF calls.
//
// Everything happens in a temporary folder with its own home, RIFF home and state: nothing of this repository or
// of the user's home is written, except the log file (in the system temporary folder unless --log says where).
// Host names come from the host integrations (riff/lib/hosts) and model names from the catalog and the review
// artifacts; this script names none.
//
// The agent's own steps are those of the fixture: each phase writes one note file, so they need no model. The
// model calls are the reviews. Each goes through test/e2e/budget-probe.mjs, which refuses a call once the run
// reached --max-usd (as far as the CLI reports its cost) or --max-calls.
//
// When no other host is installed, it can't be reached or it is out of quota, the command says which and exits 0:
// the deferred entry stays open and the support matrix keeps that host unverified.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { listModules } from '../../riff/lib/core/cli.mjs';
import { profileKey, profilesFor, reviewerConfig } from '../../riff/lib/review/chain.mjs';
import { unavailableReason } from '../../riff/lib/review/output.mjs';
import { runnerFor } from '../../riff/lib/review/runners/index.mjs';
import { loadCatalog } from '../../riff/lib/model-advice.mjs';
import { currentHost } from '../../riff/lib/routing.mjs';
import { listJobs } from '../../riff/lib/run.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const CLI = path.join(REPO, 'riff', 'bin', 'riff.mjs');
const AGENTS = path.join(REPO, 'riff', 'lib', 'hosts', 'agents');
const PROBE = path.join(HERE, 'budget-probe.mjs');
const DEFAULT_MAX_CALLS = 6;
const MAX_ACTIONS = 120;

const USAGE = `Usage: node test/e2e/real-run.mjs --other-host --max-usd USD [--max-calls N] [--log FILE]
  --other-host   build on an installed host other than the one whose session runs this command
  --max-usd USD  spending limit of the run, checked before each model call against the cost the CLIs report
  --max-calls N  at most N model calls (default ${DEFAULT_MAX_CALLS}); the limit that holds when a CLI reports no cost
  --log FILE     where the log goes (default: a new file in the system temporary folder)
Exits 0 when the run passed and when it could not happen (no other host installed, unreachable, out of quota, a
limit reached): the output says which. Paste its support matrix lines into docs/support-matrix.md.`;

class UsageError extends Error {}

function readOptions(argv) {
  const { values } = parseArgs({ args: argv, options: { 'other-host': { type: 'boolean' }, 'max-usd': { type: 'string' }, 'max-calls': { type: 'string' }, log: { type: 'string' }, help: { type: 'boolean' } } });
  if (values.help) return null;
  if (!values['other-host']) throw new UsageError('--other-host is required: this command only runs on a host other than the current one');
  const maxUsd = Number(values['max-usd']);
  if (values['max-usd'] === undefined || !(Number.isFinite(maxUsd) && maxUsd > 0)) throw new UsageError('--max-usd must be a positive amount');
  const maxCalls = Number(values['max-calls'] ?? DEFAULT_MAX_CALLS);
  if (!Number.isInteger(maxCalls) || maxCalls < 1) throw new UsageError('--max-calls must be a whole number of at least 1');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return { maxUsd, maxCalls, log: path.resolve(values.log ?? path.join(tmpdir(), `riff-real-run-${stamp}.log`)) };
}

// Every host integration, with its session environment and the binary of its CLI.
async function hostList(env) {
  return Promise.all(listModules(AGENTS).map(async (name) => {
    const module = await import(pathToFileURL(path.join(AGENTS, `${name}.mjs`)).href);
    return { name, sessionEnv: module.SESSION_ENV ?? {}, binary: runnerFor(name)?.binary?.(env) ?? name };
  }));
}

// The first line `--version` prints, or null when the binary doesn't answer.
function versionOf(binary, env) {
  const result = spawnSync(binary, ['--version'], { encoding: 'utf8', env, timeout: 30_000 });
  return result.status === 0 ? (result.stdout.trim().split('\n')[0] || 'version not printed') : null;
}

const NOT_REACHED = /ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|could not resolve|connection (?:refused|reset|error)|network|stream disconnected|timed? ?out|command not found/i;

// Why a model call failed, from what the CLI printed: one of the outcomes the deferred entry names, or null.
function classify(tail) {
  const text = String(tail ?? '');
  const limit = text.match(/(?:spending|call) limit reached \([^)]*\)/);
  if (limit) return { outcome: 'limit', reason: limit[0] };
  const known = unavailableReason(text);
  if (known === 'quota') return { outcome: 'out-of-quota', reason: 'its CLI says its quota is used up' };
  if (known === 'not-logged-in') return { outcome: 'unreachable', reason: 'its CLI is not logged in' };
  if (NOT_REACHED.test(text)) return { outcome: 'unreachable', reason: 'its CLI could not reach its service' };
  return null;
}

function writeExecutable(file, content) {
  writeFileSync(file, content);
  chmodSync(file, 0o755);
}

const TWO_PHASES = `# Two phases, p02 after p01. Each adds one note file under src/.
version: 1
project:
  name: Real run
  objective: Build two small phases on a second host
phases:
  - id: p01
    title: Add p01
    outcome: src/p01.txt holds the p01 note
    priority: P1
    depends_on: []
    owns: [src/p01.txt]
    done_when:
      - src/p01.txt exists and its only line is p01
    verify:
      - test -f src/p01.txt
  - id: p02
    title: Add p02
    outcome: src/p02.txt holds the p02 note
    priority: P1
    depends_on: [p01]
    owns: [src/p02.txt]
    done_when:
      - src/p02.txt exists and its only line is p02
    verify:
      - test -f src/p02.txt
`;

// The run itself, in `scratch`. Returns { outcome, reason, ... } and writes each step to the log.
function realRun({ options, other, hosts, scratch, log }) {
  const home = path.join(scratch, 'home');
  const project = path.join(scratch, 'project');
  const ledger = { costs: path.join(scratch, 'costs.txt'), calls: path.join(scratch, 'calls.ndjson') };
  mkdirSync(home, { recursive: true });
  mkdirSync(path.join(project, 'src'), { recursive: true });

  // RIFF sees a session of the other host and a scratch home; no variable of any host session leaks in.
  const prefixes = hosts.map((host) => host.name.toUpperCase().replace(/[^A-Z0-9]+/g, '_'));
  const stripped = Object.fromEntries(Object.entries(process.env).filter(([key]) => prefixes.some((prefix) => key.startsWith(prefix))));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_') && !key.startsWith('RIFF_') && !(key in stripped)));
  Object.assign(env, { HOME: home, RIFF_HOME: path.join(scratch, 'riff-home'), RIFF_IDEAS_FILE: path.join(scratch, 'ideas.ndjson'), ...other.sessionEnv });
  // The reviewer CLIs find their own login: the probe restores the caller's home and the host variables that
  // locate a login, never a session marker.
  const restored = { HOME: process.env.HOME, ...Object.fromEntries(Object.entries(stripped).filter(([key]) => /_(?:HOME|CONFIG_DIR|API_KEY|AUTH_TOKEN|BASE_URL)$/.test(key))) };

  const git = (...args) => execFileSync('git', ['-c', 'user.name=RIFF real run', '-c', 'user.email=real-run@example.invalid', ...args], { cwd: project, env, encoding: 'utf8' }).trim();
  writeFileSync(path.join(project, 'ROADMAP.yaml'), TWO_PHASES);
  writeFileSync(path.join(project, 'PROJECT.md'), '# Real run\n\nA fixture project: each phase adds one note file under src/.\n');
  writeFileSync(path.join(project, 'taste.md'), '# Taste\n\nKeep each note to one line.\n');
  git('init', '-q');
  git('add', '--', 'ROADMAP.yaml', 'PROJECT.md', 'taste.md');
  git('commit', '-qm', 'Baseline');
  const riff = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: project, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const ok = (...args) => {
    const result = riff(...args);
    appendFileSync(log, `$ riff ${args.join(' ')}\n${result.stdout}${result.stderr}(exit ${result.status})\n`);
    if (result.status !== 0 && result.status !== 75) throw Object.assign(new Error(`riff ${args.join(' ')} exited ${result.status}: ${`${result.stderr}${result.stdout}`.trim().slice(-400)}`), { riff: true });
    return result.stdout;
  };
  ok('init', '--project-root', project, '--non-interactive');

  // Each reviewer CLI the functional and delivery reviews may call goes through the probe.
  const settings = reviewerConfig(JSON.parse(readFileSync(path.join(project, '.riff-data', 'config.json'), 'utf8')));
  const vias = [...new Set(['functional', 'delivery'].flatMap((type) => profilesFor(settings, type)).map((profile) => profile.via))].filter((via) => runnerFor(via)?.binary);
  for (const via of vias) {
    const config = path.join(scratch, `probe-${via}.json`);
    writeFileSync(config, JSON.stringify({ real: runnerFor(via).binary(process.env), maxUsd: options.maxUsd, maxCalls: options.maxCalls, ...ledger, env: restored }));
    const shim = path.join(scratch, `reviewer-${via}`);
    writeExecutable(shim, `#!/bin/sh\nexec '${process.execPath}' '${PROBE}' '${config}' "$@"\n`);
    env[`RIFF_REVIEW_${via.toUpperCase()}_BIN`] = shim;
  }
  const reviewers = ['functional', 'delivery'].map((type) => `${type}: ${profilesFor(settings, type).map(profileKey).join(', ') || 'none'}`).join('; ');
  appendFileSync(log, `Reviewer lists: ${reviewers}\n`);

  const calls = () => (existsSync(ledger.calls) ? readFileSync(ledger.calls, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
  const figures = () => {
    const made = calls().filter((call) => !call.refused);
    const reported = made.filter((call) => call.cost !== null);
    return { calls: made.length, costUsd: reported.length ? reported.reduce((sum, call) => sum + call.cost, 0) : null, unreported: made.length - reported.length };
  };
  const result = (outcome, reason) => {
    const artifacts = path.join(project, '.riff-data', 'reviews');
    const reviewedBy = existsSync(artifacts) ? [...new Set(readdirSync(artifacts).filter((file) => file.endsWith('.json')).map((file) => {
      try { return JSON.parse(readFileSync(path.join(artifacts, file), 'utf8')).reviewer?.id ?? null; } catch { return null; }
    }).filter(Boolean))] : [];
    return { outcome, reason, reviewers, reviewedBy, ...figures() };
  };

  for (let count = 0; count < MAX_ACTIONS; count += 1) {
    const action = JSON.parse(ok('next', '--json'));
    appendFileSync(log, `next: ${JSON.stringify(action)}\n`);
    try {
      if (action.action === 'stop') return result('stopped', action.reason);
      if (action.action === 'final-report') {
        ok(...action.command);
        const state = JSON.parse(readFileSync(path.join(project, '.riff-data', 'state.json'), 'utf8'));
        const open = state.phases.filter((phase) => phase.status !== 'completed').map((phase) => `${phase.id} ${phase.status}`);
        return result(open.length ? 'partial' : 'pass', open.length ? `final report written; not completed: ${open.join(', ')}` : `final report written; ${state.phases.length} phases completed`);
      }
      if (action.command === null) {
        if (['build', 'fix'].includes(action.action)) {
          writeFileSync(path.join(project, 'src', `${action.phase}.txt`), `${action.phase}\n`);
          git('add', '--', `src/${action.phase}.txt`);
        } else if (action.action === 'commit') git('commit', '-qm', `Deliver ${action.phase}`);
        else return result('stopped', `no step for ${action.action}: ${action.reason}`);
        continue;
      }
      if (action.action === 'improve') writeFileSync(path.join(project, action.command[action.command.indexOf('--file') + 1]), '[]\n');
      const output = ok(...action.command);
      if (['review', 'delivery-review'].includes(action.action)) {
        for (const command of [JSON.parse(output).record ?? []].flat()) {
          const recorded = spawnSync('sh', ['-c', command.replace(/^riff /, `'${process.execPath}' '${CLI}' `)], { cwd: project, env, encoding: 'utf8' });
          appendFileSync(log, `$ ${command}\n${recorded.stdout}${recorded.stderr}(exit ${recorded.status})\n`);
          if (recorded.status !== 0) throw Object.assign(new Error(`record failed: ${recorded.stderr.trim().slice(-400)}`), { riff: true });
        }
      }
    } catch (error) {
      if (!error.riff) throw error;
      // A failed review call says why in the probe's ledger: the last call is the one that failed.
      const why = classify(calls().map((call) => call.refused ?? call.tail).at(-1)) ?? classify(error.message);
      return why ? result(why.outcome, why.reason) : result('stopped', error.message);
    }
  }
  return result('stopped', `no final report after ${MAX_ACTIONS} actions`);
}

const OUTCOME_TEXT = {
  pass: 'pass',
  partial: 'final report with phases not completed',
  stopped: 'stopped',
  limit: 'not run to the end: a limit of the run was reached',
  'out-of-quota': 'not run: out of quota',
  unreachable: "not run: can't be reached",
  'not-installed': 'not run: not installed',
};

// The lines for the real-run block of docs/support-matrix.md.
function matrixLines(run) {
  const cost = run.calls === undefined ? 'none (no model call)'
    : run.costUsd === null ? `not reported by the CLI (${run.calls} model call(s) of at most ${run.maxCalls}; --max-usd ${run.maxUsd} could not be applied)`
      : `${run.costUsd.toFixed(4)} USD of at most ${run.maxUsd} USD, as reported by the CLI${run.unreported ? ` (${run.unreported} call(s) reported no cost)` : ''}; ${run.calls} model call(s)`;
  return [
    `- Date: ${run.date}`,
    `- Host: ${run.host ?? 'none'}${run.version ? ` (${run.version})` : ''}, run from ${run.current}`,
    `- Worker profile on that host: ${run.profile ?? 'unknown'}`,
    `- Reviewers: ${run.reviewedBy?.length ? run.reviewedBy.join(', ') : 'none answered'}${run.reviewers ? ` (lists: ${run.reviewers})` : ''}`,
    `- Result: ${OUTCOME_TEXT[run.outcome]}: ${run.reason}`,
    `- Cost: ${cost}`,
    `- Log: ${run.log}`,
  ];
}

async function main(argv) {
  const options = readOptions(argv);
  if (!options) { console.log(USAGE); return 0; }
  const current = currentHost(process.env);
  if (!current) throw new UsageError('no host integration recognizes this environment: run the command from a session of the host that built this version');
  const hosts = await hostList(process.env);
  mkdirSync(path.dirname(options.log), { recursive: true });
  writeFileSync(options.log, `RIFF real run, ${new Date().toISOString()}\nCurrent host: ${current}\nLimits: ${options.maxUsd} USD, ${options.maxCalls} model calls\n`);
  const candidates = hosts.filter((host) => host.name !== current).map((host) => ({ ...host, version: versionOf(host.binary, process.env) }));
  const other = candidates.find((host) => host.version);
  const catalog = loadCatalog();
  const base = { date: new Date().toISOString().slice(0, 10), current, maxUsd: options.maxUsd, maxCalls: options.maxCalls, log: options.log };
  let run;
  if (!other) {
    run = { ...base, host: candidates.map((host) => host.name).join(', ') || null, outcome: 'not-installed', reason: candidates.length ? `${candidates.map((host) => `${host.name} (${host.binary})`).join(', ')} doesn't answer --version on this machine` : 'RIFF has no host integration besides the current one' };
  } else {
    const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'riff-real-run-')));
    appendFileSync(options.log, `Other host: ${other.name} (${other.version})\nScratch folder: ${scratch}\n`);
    try {
      run = { ...base, host: other.name, version: other.version, profile: catalog.roles?.hosts?.[other.name]?.['whole-phase'] ?? null, ...realRun({ options, other, hosts, scratch, log: options.log }) };
    } finally {
      // Nothing detached outlives the run, then the scratch folder goes.
      const project = path.join(scratch, 'project');
      const deadline = Date.now() + 120_000;
      while (existsSync(path.join(project, '.riff-data')) && listJobs(project).some((job) => job.status === 'running') && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
      rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  const lines = matrixLines(run);
  appendFileSync(options.log, `\nResult\n${lines.join('\n')}\n`);
  console.log(`Real run on another host: ${OUTCOME_TEXT[run.outcome]}: ${run.reason}`);
  console.log(`Log: ${options.log}`);
  console.log(`\nSupport matrix lines (docs/support-matrix.md, real run block):\n${lines.join('\n')}`);
  if (run.outcome === 'pass') console.log(`\nResolve the deferred entry with: riff deferred resolve ID --evidence ${options.log} --status pass`);
  return run.outcome === 'stopped' ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}
