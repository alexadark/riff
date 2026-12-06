import { spawn, spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fail, optionRequired, parseOptions, sha } from '../core/cli.mjs';
import { event } from '../core/events.mjs';
import { gitRoot } from '../core/git.mjs';
import { LOCK_BUSY_EXIT, withLockRetry } from '../core/lock.mjs';
import { CLI_SCRIPT, pathsFor, readJson } from '../core/paths.mjs';
import { reviewerConfig } from '../review/chain.mjs';
import { REVIEW_TYPES } from '../review/prompt.mjs';
import { REVIEW_READY, REVIEW_SNAPSHOT_ENV, runSingleReview } from '../review/run.mjs';
import { awaitJob, beginJob, detachedJob, JOB_ENV, latestJob, listJobs, relayJob } from '../run.mjs';

export const usage = [
  "riff review run --type discovery|functional|security|delivery|functional,security [--phase ID[,ID...]|--quick] [--since REF] [--timeout-minutes 25]",
  "riff review status [--phase ID] [--wait]   (the last detached review: running, or its output and exit code)",
];

function reviewTypes(value) {
  const types = [...new Set(String(value).split(',').map((item) => item.trim()).filter(Boolean))];
  if (!types.length || types.some((type) => !REVIEW_TYPES.includes(type))) throw new Error(`--type must be one or more of ${REVIEW_TYPES.join(', ')}, comma-separated`);
  if (types.length > 1 && types.some((type) => !['functional', 'security'].includes(type))) throw new Error('only functional and security reviews can run together (--type functional,security)');
  return types;
}

const REVIEW_KILL_GRACE_MS = 30_000;

// Runs one child CLI per review (type and phase) in its own process group, bounded by the shared deadline.
// `started` resolves once the child has resolved its target, so the next child can start.
function spawnReview(root, { type, phase }, options, deadline, children) {
  const args = [CLI_SCRIPT, 'review', 'run', '--type', type, ...(phase ? ['--phase', phase] : []), ...(options.quick ? ['--quick'] : []), ...(options.since ? ['--since', String(options.since)] : [])];
  let ready;
  const started = new Promise((resolve) => { ready = resolve; });
  const finished = new Promise((resolve) => {
    const env = { ...process.env, RIFF_REVIEW_CHILD: '1', RIFF_REVIEW_DEADLINE_MS: String(deadline) };
    delete env[JOB_ENV];
    delete env[REVIEW_SNAPSHOT_ENV];
    // A detached review goes on after the caller has committed and moved on: it reads a snapshot (review/run.mjs).
    if (options.detach === true) env[REVIEW_SNAPSHOT_ENV] = '1';
    const child = spawn(process.execPath, args, { cwd: root, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env });
    children.add(child);
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      if (stderr.includes(REVIEW_READY)) ready();
    });
    const kill = (signal) => { try { process.kill(-child.pid, signal); } catch { /* already gone */ } };
    const timer = setTimeout(() => { timedOut = true; kill('SIGTERM'); setTimeout(() => kill('SIGKILL'), 10_000).unref(); }, Math.max(0, deadline - Date.now()) + REVIEW_KILL_GRACE_MS);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      // The child is gone; a reviewer CLI that ignored SIGTERM must not outlive it.
      if (timedOut) kill('SIGKILL');
      children.delete(child);
      ready();
      resolve({ type, phase, code, signal, stdout, stderr: stderr.replace(`${REVIEW_READY}\n`, ''), timedOut });
    });
  });
  return { started, finished };
}

const gitOut = (root, args) => {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return result.status === 0 ? result.stdout.trim() : null;
};

// --detach (a background review, riff/references/background-reviews.md): returns once every review of the job has
// resolved what it judges (the job writes `ready`), so the phase can be committed and completed meanwhile. A job
// that ended before that is handed over like a waited review when it failed, so its error shows at once.
function startedOnly(root, job) {
  let current = job;
  while (current.status === 'running' && !existsSync(path.join(job.dir, 'ready'))) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    current = listJobs(root).find((entry) => entry.id === job.id) ?? current;
  }
  if (current.status !== 'running' && current.exit !== 0) { relayJob(current, `riff ${current.args.join(' ')}`); return; }
  process.stdout.write(`${JSON.stringify({ status: 'started', job: job.id, phases: job.phases, types: job.types, candidate: job.candidate }, null, 2)}\n`);
}

// Runs the review in a detached job (riff/lib/run.mjs) and relays its output: the caller may die, the review goes
// on. The same review of the same trees already running, or finished and not handed over, is joined.
function detachedReview(root, tokens, options, types) {
  const phases = options.phase ? [...new Set(String(options.phase).split(',').map((item) => item.trim()).filter(Boolean))] : [];
  const candidate = gitOut(root, ['write-tree']);
  const head = gitOut(root, ['rev-parse', '--verify', '-q', 'HEAD']);
  const job = detachedJob(root, { kind: 'review', key: sha(JSON.stringify(['review', tokens, candidate, head])), phases, types, candidate, head, args: ['review', ...tokens] });
  if (options.detach === true) { startedOnly(root, job); return; }
  relayJob(awaitJob(root, job), `riff review ${tokens.join(' ')}`);
}

// `riff review status [--phase ID] [--wait]`: the last detached review (of the phase). Running: says so, or waits
// with --wait. Ended: prints the review's own output and exit code, as `riff review run` would have.
function reviewStatus(root, options) {
  const phase = typeof options.phase === 'string' ? options.phase : null;
  let job = latestJob(root, (entry) => entry.kind === 'review' && (!phase || entry.phases.includes(phase)));
  if (job?.status === 'running' && options.wait === true) job = awaitJob(root, job);
  if (!job || job.status === 'running') {
    const summary = job ? { status: 'running', job: job.id, types: job.types, phases: job.phases, started_at: job.started_at, pid: job.pid } : { status: 'none', ...(phase ? { phase } : {}) };
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    return;
  }
  relayJob(job, `riff ${job.args.join(' ')}`);
}

async function cmdReview(tokens) {
  const root = gitRoot();
  if (tokens[0] === 'status') { reviewStatus(root, parseOptions(tokens.slice(1))); return; }
  if (tokens[0] !== 'run') throw new Error('use riff review run --type discovery|functional|security|delivery|functional,security [--phase ID[,ID...]|--quick] [--since REF] [--timeout-minutes N]');
  const options = parseOptions(tokens.slice(1));
  const types = reviewTypes(optionRequired(options, 'type'));
  if (process.env.RIFF_REVIEW_CHILD === '1') {
    if (types.length !== 1) throw new Error('a review child runs exactly one type');
    runSingleReview(root, types[0], options);
    return;
  }
  const config = readJson(pathsFor(root).config, false) ?? {};
  const minutes = options.timeout_minutes === undefined ? reviewerConfig(config).runTimeoutMinutes : Number(options.timeout_minutes);
  if (!(minutes > 0)) throw new Error('--timeout-minutes must be a positive number');
  const jobDir = process.env[JOB_ENV];
  if (!beginJob()) { detachedReview(root, tokens, options, types); return; }
  const deadline = Date.now() + minutes * 60_000;
  const children = new Set();
  const stopChildren = (signal) => {
    for (const child of children) { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ } }
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', stopChildren);
  process.once('SIGTERM', stopChildren);
  // --phase a,b reviews every phase of a batch on the same candidate.
  const phases = options.phase ? [...new Set(String(options.phase).split(',').map((item) => item.trim()).filter(Boolean))] : [null];
  const runs = [];
  for (const job of phases.flatMap((phase) => types.map((type) => ({ type, phase })))) {
    const child = spawnReview(root, job, options, deadline, children);
    runs.push(child.finished);
    await child.started;
  }
  // Every review has resolved what it judges: a caller started with --detach may move on.
  writeFileSync(path.join(jobDir, 'ready'), `${new Date().toISOString()}\n`);
  const results = await Promise.all(runs);
  const outcomes = results.map((result) => {
    if (result.timedOut) {
      withLockRetry(root, () => event(root, 'review_timeout', { reviewType: result.type, phase: result.phase, minutes }));
      return { type: result.type, phase: result.phase, status: 'timeout', error: `the ${result.type} review exceeded ${minutes} minutes and was stopped; nothing was recorded. Retry later or raise --timeout-minutes.` };
    }
    // A review whose child couldn't take the lock still printed its verdict and record command.
    if (result.code !== 0 && result.code !== LOCK_BUSY_EXIT) return { type: result.type, phase: result.phase, status: 'error', error: result.stderr.replace(/^RIFF: /, '').trim() || `review process exited ${result.code ?? result.signal}` };
    try { return JSON.parse(result.stdout); }
    catch { return { type: result.type, phase: result.phase, status: 'error', error: 'review process printed no JSON result' }; }
  });
  const failed = outcomes.filter((outcome) => ['timeout', 'error'].includes(outcome.status));
  const busy = outcomes.some((outcome) => outcome.lock === 'busy');
  if (results.length === 1) {
    // One review keeps the historical single-object output and error text.
    if (failed.length) fail(failed[0].error);
    process.stdout.write(`${JSON.stringify(outcomes[0], null, 2)}\n`);
    if (busy) process.exitCode = LOCK_BUSY_EXIT;
    return;
  }
  process.stdout.write(`${JSON.stringify({ reviews: outcomes, record: outcomes.map((outcome) => outcome.record).filter(Boolean) }, null, 2)}\n`);
  if (failed.length) process.exitCode = 1;
  else if (busy) process.exitCode = LOCK_BUSY_EXIT;
}

export async function main(tokens) {
  try { await cmdReview(tokens); } catch (error) { fail(error.message); }
}
