import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { sha } from '../core/cli.mjs';
import { receiptFor } from '../core/evidence.mjs';
import { pathsFor, stateDirFor } from '../core/paths.mjs';
import { readState, TERMINAL_PHASE_STATES } from '../core/state.mjs';
import { checkTerminalPhaseEvidence, discoveryGate, pendingObservationError, phaseProof, proofVerdict, requireValidation } from '../gates.mjs';
import { baseGuardrails } from '../guardrails.mjs';
import { improvementPassError } from '../improvements.mjs';
import { setAsidePhases } from '../phase-selection.mjs';
import { bestAttemptPlan, failedRounds, reviewLimits } from '../review/rounds.mjs';
import { changedPlanFields, readRoadmap } from '../roadmap.mjs';
import { readRunContract } from '../run-contract.mjs';
import { callerOf, driverAlive, listJobs, relationTo } from '../run.mjs';
import { classifyVerifyLines, proofsFor } from '../verify-commands.mjs';
import { commandKey } from '../wave/validate.mjs';
import { phaseHasExecutionHistory } from '../wave/sync.mjs';

// Gathers what the transition table decides on: the RIFF state (with the events it appended), the roadmap, the run
// contract and a handful of Git facts. Reading only: no validation, no reviewer, no network, no write to the state
// folder or the working tree. `git write-tree` may add the staged tree to Git's object store, as `riff wave context`
// does; that is the only trace. Cheap enough for a hook: a few Git commands, plus a few per active phase.
//
// The result is plain data, documented field by field below, so tests can build it by hand.
//
// {
//   errors: [],              reasons the state, roadmap or run contract can't be read (row T-01)
//   stateDir,                the state folder, relative to the project root
//   state,                   the RIFF state as read
//   roadmap: { changed, refused }  whether riff wave sync would change the phases, or refuses (T-05)
//   contract: null | { onReviewLimit, accessesForUnfinished }   the run contract, when the project has one
//   discovery: { enrolled, error }   the result of the discovery gate (T-06)
//   observationError,        in an enrolled project, the pending HIGH or CRITICAL observation that blocks completion
//   access: { state, missing }   'unknown', 'ok', 'missing' (preflight found some) or 'refused' (an activation was
//                            refused), from the last preflight or refused activation since the last run closed (T-07)
//   driver: null | { session, pid, host, heartbeatAt, alive, caller }   the driver of the open run (null when no run is
//                            open; session null when none is recorded), whether it is alive (process and heartbeat),
//                            and who calls: 'self', 'other' or 'unknown' (riff/lib/run.mjs, callerOf) (T-02, T-08)
//   jobs: []                 detached validations and reviews of the open run, see jobFacts (T-03, T-04)
//   git: { head, headTree, staged, unstaged }   HEAD, its tree, the staged tree, tracked files with unstaged changes
//   maxFailedRounds,         the review round limit, as the review commands read it
//   phases: { [id]: ... }    for each active phase, see activePhaseFacts
//   pendingIntegration: []   phases completed in a batch worktree and not here: { phase, worktree, branch, merged }
//   end: null | { terminalError, trackedClean, delivery: { valid, failedOnHead } }   when no phase is active and
//                            every phase is finished or set aside (phase-selection.mjs, setAsidePhases)
// }

const git = (root, args, input) => {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
  return result.status === 0 ? result.stdout.trim() : null;
};
const lines = (text) => (text ? text.split('\n').filter(Boolean) : []);

// Resolves several revisions in one Git call; a revision that doesn't resolve gives null.
function resolve(root, revisions) {
  const out = lines(git(root, ['cat-file', '--batch-check=%(objectname)'], `${revisions.join('\n')}\n`));
  return revisions.map((_, index) => (/^[0-9a-f]{40,64}$/.test(out[index] ?? '') ? out[index] : null));
}

// `who` says who asks: `{ env }` for a command (the process environment by default), `{ payload }` for a host hook.
export function readFacts(root, who = {}) {
  const stateDir = stateDirFor(root);
  const facts = { errors: [], stateDir, state: null, roadmap: { changed: false, refused: null }, contract: null, discovery: { enrolled: false, error: null }, observationError: null, access: { state: 'unknown', missing: [] }, driver: null, jobs: [], git: null, maxFailedRounds: 2, phases: {}, pendingIntegration: [], end: null };
  try { facts.state = readState(root); }
  catch (error) { facts.errors.push(`RIFF state can't be read (${error.message}); run riff init`); }
  let roadmap = null;
  try { roadmap = readRoadmap(root); }
  catch (error) { facts.errors.push(error.message); }
  try {
    const contract = readRunContract(root);
    if (contract && facts.state) facts.contract = { onReviewLimit: contract.on_review_limit, accessesForUnfinished: accessesForUnfinished(contract, facts.state) };
  } catch (error) { facts.errors.push(error.message); }
  if (!facts.errors.length) {
    // Anything else that can't be read (an invalid configuration, an unreadable receipt) is reported the same way.
    try { return gatherFacts(root, facts, roadmap, who); }
    catch (error) { facts.errors.push(error.message); }
  }
  return { ...facts, state: facts.state ?? { phases: [] }, phases: {}, git: { head: null, headTree: null, staged: null, unstaged: [] } };
}

function gatherFacts(root, facts, roadmap, who) {
  const { state } = facts;
  facts.driver = driverFacts(state, who);
  facts.roadmap = roadmapChange(root, state, roadmap);
  facts.discovery = discoveryFacts(root, state);
  if (facts.discovery.enrolled) facts.observationError = pendingObservationError(state);
  facts.access = accessFacts(root);
  facts.maxFailedRounds = reviewLimits(root).maxFailedRounds;
  const active = state.phases.filter((phase) => phase.status === 'active');
  const bases = [...new Set(active.map((phase) => phase.baseCommit).filter(Boolean))];
  const [head, headTree, ...baseTrees] = resolve(root, ['HEAD', 'HEAD^{tree}', ...bases.map((base) => `${base}^{tree}`)]);
  facts.git = { head, headTree, staged: git(root, ['write-tree']), unstaged: lines(git(root, ['diff', '--name-only'])) };
  facts.jobs = jobFacts(root, state, facts.git);
  const changed = new Map(bases.map((base, index) => [base, baseTrees[index] && facts.git.staged ? lines(git(root, ['diff', '--name-only', '--no-renames', baseTrees[index], facts.git.staged])) : []]));
  const retries = retryTimes(root);
  for (const phase of active) {
    const base = { tree: baseTrees[bases.indexOf(phase.baseCommit)] ?? null, changed: changed.get(phase.baseCommit) ?? [] };
    facts.phases[phase.id] = activePhaseFacts(root, state, phase, facts.git, base, retries.get(phase.id) ?? null);
    // Only a run contract that keeps the best attempt needs the plan; it reads Git and the stored evidence.
    if (facts.contract?.onReviewLimit === 'best-attempt') facts.phases[phase.id].bestAttempt = bestAttemptFacts(root, state, phase, facts);
  }
  facts.pendingIntegration = pendingIntegration(root, state);
  if (!active.length) facts.end = endFacts(root, state, facts.git);
  return facts;
}

function driverFacts(state, who) {
  const run = state.runs?.current;
  if (!run) return null;
  const driver = run.driver ?? null;
  return {
    session: driver?.session ?? null, pid: driver?.pid ?? null, host: driver?.host ?? null, heartbeatAt: run.heartbeat_at ?? null,
    alive: driverAlive(driver, run.heartbeat_at), caller: relationTo(driver, callerOf(driver, who)),
  };
}

// The detached jobs of the open run (riff/lib/run.mjs), each as
// { id, kind, phases, types, status, startedAt, recorded, record: null | { phase, type, text, argv } }.
// `status` is 'running', 'finished' or 'failed'. A finished validation records itself. A finished review is
// recorded when each artifact it printed was stored as evidence; `record` is the first that wasn't, with its
// record command (argv null when the command holds placeholders to fill). A review of trees that are no longer the
// staged tree and HEAD can't be recorded any more and counts as recorded.
function jobFacts(root, state, { head, staged }) {
  const run = state.runs?.current?.id;
  if (!run) return [];
  return listJobs(root).filter((job) => job.run === run && ['validation', 'review'].includes(job.kind)).map((job) => {
    const record = job.kind === 'review' && job.status === 'finished' && job.candidate === staged && job.head === head ? unrecordedReview(root, job) : null;
    return { id: job.id, kind: job.kind, phases: job.phases ?? [], types: job.types ?? [], status: job.status, startedAt: job.started_at, recorded: !record, record };
  });
}

function unrecordedReview(root, job) {
  let output;
  try { output = JSON.parse(readFileSync(path.join(job.dir, 'out'), 'utf8')); } catch { return null; }
  for (const entry of Array.isArray(output?.reviews) ? output.reviews : [output]) {
    if (typeof entry?.record !== 'string' || typeof entry.artifact !== 'string') continue;
    // A record command stores the artifact as evidence under its hash (core/evidence.mjs): it was recorded once that
    // file exists, even when a later round replaced the receipt.
    const kind = entry.type === 'delivery' ? 'delivery' : ['functional', 'security'].includes(entry.type) && entry.phase ? `${entry.phase}-${entry.type}` : null;
    if (!kind) continue;
    let hash;
    try { hash = sha(readFileSync(path.join(root, entry.artifact))); } catch { continue; }
    if (existsSync(path.join(root, stateDirFor(root), 'evidence', `${kind}-${hash}.json`))) continue;
    const words = commandWords(entry.record);
    const placeholders = /'<[^']*>'/.test(entry.record);
    return { phase: entry.phase ?? null, type: entry.type, text: entry.record, argv: words?.[0] === 'riff' && !placeholders ? words.slice(1) : null };
  }
  return null;
}

// Splits a record command as a POSIX shell splits plain words: single quotes, double quotes and backslashes, no
// expansion. Null for anything else.
export function commandWords(text) {
  const words = [];
  let word = null;
  let quote = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote === "'") { if (char === "'") quote = null; else word += char; continue; }
    if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === '\\' && index + 1 < text.length) word += text[++index];
      else word += char;
      continue;
    }
    if (/\s/.test(char)) { if (word !== null) words.push(word); word = null; continue; }
    if (/[;&|<>`$()]/.test(char)) return null;
    word ??= '';
    if (char === "'" || char === '"') quote = char;
    else if (char === '\\' && index + 1 < text.length) word += text[++index];
    else word += char;
  }
  if (quote) return null;
  if (word !== null) words.push(word);
  return words;
}

function accessesForUnfinished(contract, state) {
  const unfinished = state.phases.filter((phase) => !TERMINAL_PHASE_STATES.has(phase.status)).map((phase) => phase.id);
  return contract.accesses.filter((access) => (access.phases.includes('*') ? unfinished.length > 0 : access.phases.some((id) => unfinished.includes(id)))).length;
}

// Whether `riff wave sync` would change the phases, and whether it would refuse: the same comparisons it makes.
function roadmapChange(root, state, roadmap) {
  const prior = new Map(state.phases.map((phase) => [phase.id, phase]));
  const incoming = new Set(roadmap.phases.map((phase) => phase.id));
  const knownIds = new Set(incoming);
  const removed = state.phases.filter((phase) => !incoming.has(phase.id));
  const kept = removed.filter((phase) => phaseHasExecutionHistory(root, state, phase));
  if (kept.length) return { changed: true, refused: `ROADMAP.yaml no longer lists ${kept.map((phase) => phase.id).join(', ')}, which already ran; keep their history in the roadmap` };
  let changed = removed.length > 0 || roadmap.phases.map((phase) => phase.id).join('\n') !== state.phases.map((phase) => phase.id).join('\n');
  for (const phase of roadmap.phases) {
    const before = prior.get(phase.id);
    if (!before) { changed = true; continue; }
    if (['active', ...TERMINAL_PHASE_STATES].includes(before.status)) {
      const fields = changedPlanFields(before, phase, knownIds);
      if (fields.length) return { changed: true, refused: `the plan of ${before.status} phase ${phase.id} changed (${fields.join(', ')}); restore it or record the change through evolve` };
      // A phase that never had done_when or verify receives them once.
      if (['done_when', 'verify'].some((field) => !(before[field]?.length) && phase[field].length)) changed = true;
      continue;
    }
    if (Object.keys(phase).some((key) => key !== 'status' && JSON.stringify(phase[key]) !== JSON.stringify(before[key]))) changed = true;
  }
  return { changed, refused: null };
}

function discoveryFacts(root, state) {
  try { return { enrolled: discoveryGate(root, state) !== null, error: null }; }
  catch (error) { return { enrolled: true, error: error.message }; }
}

// The events of the state folder this table reads, in order. Lines are filtered by type before they are parsed.
function readEvents(root, types) {
  const file = pathsFor(root).events;
  if (!existsSync(file)) return [];
  const wanted = types.map((type) => `"type":"${type}"`);
  return readFileSync(file, 'utf8').split('\n').filter((line) => wanted.some((text) => line.includes(text))).flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

// The last access check since the last run closed: a preflight (with what it found missing) or a refused activation.
function accessFacts(root) {
  const events = readEvents(root, ['run_finished', 'preflight_checked', 'activation_refused']);
  const since = events.slice(events.findLastIndex((entry) => entry.type === 'run_finished') + 1);
  const last = since.at(-1);
  if (!last) return { state: 'unknown', missing: [] };
  const missing = Array.isArray(last.missing) ? last.missing : [];
  if (last.type === 'activation_refused') return { state: 'refused', missing };
  return { state: missing.length ? 'missing' : 'ok', missing };
}

// When `wave retry` last recorded the targeted correction of each phase.
function retryTimes(root) {
  return new Map(readEvents(root, ['targeted_retry']).map((entry) => [entry.phase, entry.at ?? null]));
}

// For an active phase:
// {
//   baseTree,              the tree of the commit the phase started from
//   changed: [],           files that differ between that tree and the staged tree
//   verify: { commands, neverRed }   verify lines that are commands, and those `wave validate --run` would refuse
//                          (never seen failing, not a guardrail of the base commit)
//   validation: { exact, valid }     exact: valid for this exact staged tree, as a review requires;
//                          valid: the gates' verdict for the staged tree
//   reviews: { [type]: { valid, failedOnStaged, failedRounds } }   for functional and security
//   stagedProof, headProof the first proof kind that fails for the staged tree and for HEAD's tree, or null
//   retryAt,               when the targeted correction was last recorded, or null
//   improvementNeeded,     the last open phase without its improvement pass
//   bestAttempt,           with a run contract that keeps the best attempt: null, or what accepting it would do
//                          (see bestAttemptFacts)
// }
function activePhaseFacts(root, state, phase, { headTree, staged }, { tree: baseTree, changed }, retryAt) {
  const commands = classifyVerifyLines(root, phase.verify).filter((entry) => entry.argv);
  // Lines never seen failing count when they are guardrails of the base commit; Git is read only for those.
  let neverRed = phase.expectRed ? proofsFor(phase, commands, () => false, undefined).refused : [];
  if (neverRed.length) {
    const pinned = new Set(baseGuardrails(root, phase.baseCommit).map((entry) => commandKey(entry.command)));
    neverRed = proofsFor(phase, commands, (args) => pinned.has(commandKey(args)), undefined).refused;
  }
  let exact = true;
  try { requireValidation(root, phase, staged); } catch { exact = false; }
  const reviews = {};
  for (const type of ['functional', 'security']) {
    const receipt = receiptFor(root, phase, type);
    reviews[type] = {
      valid: proofVerdict(root, state, { kind: type, phase, tree: staged }).valid,
      failedOnStaged: receipt?.status === 'fail' && receipt.candidate === staged,
      failedRounds: failedRounds(phase, type),
    };
  }
  const stagedProof = phaseProof(root, state, phase, staged).failure?.kind ?? null;
  return {
    baseTree,
    changed,
    verify: { commands: commands.length, neverRed },
    validation: { exact, valid: proofVerdict(root, state, { kind: 'validation', phase, tree: staged }).valid },
    reviews,
    stagedProof,
    headProof: !headTree ? 'validation' : headTree === staged ? stagedProof : phaseProof(root, state, phase, headTree).failure?.kind ?? null,
    retryAt,
    improvementNeeded: improvementPassError(state, phase) !== null,
  };
}

// The best attempt of an active phase at its review round limit, from review/rounds.mjs (bestAttemptPlan), the
// function `wave complete --best-attempt` follows: { types, candidate, rounds, findings: [{ type, severity }],
// problem: null | { kind, reason } }, or null when no review type is at its limit.
function bestAttemptFacts(root, state, phase, facts) {
  const plan = bestAttemptPlan(root, state, phase, { staged: facts.git.staged, unstaged: facts.git.unstaged, maxFailedRounds: facts.maxFailedRounds });
  if (!plan) return null;
  return {
    types: plan.types,
    candidate: plan.best?.candidate ?? null,
    rounds: plan.best?.rounds ?? [],
    findings: (plan.best?.findings ?? []).map((finding) => ({ type: finding.type, severity: finding.severity })),
    problem: plan.problem,
  };
}

// Phases completed in a linked worktree's own state and not finished here, with whether their commit is in HEAD.
function pendingIntegration(root, state) {
  const here = new Map(state.phases.map((phase) => [phase.id, phase]));
  const pending = [];
  // A main checkout without linked worktrees has no worktrees folder: no Git call then.
  const dotGit = path.join(root, '.git');
  try { if (lstatSync(dotGit).isDirectory() && !existsSync(path.join(dotGit, 'worktrees'))) return pending; } catch { /* ask Git */ }
  const blocks = (git(root, ['worktree', 'list', '--porcelain']) ?? '').split('\n\n').slice(1);
  for (const block of blocks) {
    const worktree = block.match(/^worktree (.+)$/m)?.[1];
    if (!worktree || path.resolve(worktree) === path.resolve(root)) continue;
    const folder = path.join(worktree, stateDirFor(worktree));
    let theirs;
    try {
      if (!lstatSync(folder).isDirectory()) continue;
      theirs = JSON.parse(readFileSync(path.join(folder, 'state.json'), 'utf8'));
    } catch { continue; }
    for (const phase of Array.isArray(theirs?.phases) ? theirs.phases : []) {
      const mine = here.get(phase?.id);
      if (phase.status !== 'completed' || !phase.commit || !mine || TERMINAL_PHASE_STATES.has(mine.status)) continue;
      const merged = spawnSync('git', ['merge-base', '--is-ancestor', phase.commit, 'HEAD'], { cwd: root, stdio: 'ignore' }).status === 0;
      pending.push({ phase: phase.id, worktree, branch: block.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? null, merged });
    }
  }
  return pending.sort((left, right) => left.phase.localeCompare(right.phase));
}

// After the last phase: whether every finished phase keeps its proof, HEAD is clean, and the delivery review holds.
// Phases set aside for the run (a stop with a recorded blocker kind and its dependents) don't hold the end back.
function endFacts(root, state, { headTree, staged, unstaged }) {
  const aside = setAsidePhases(state.phases);
  if (!state.runs?.current || state.phases.some((phase) => !TERMINAL_PHASE_STATES.has(phase.status) && !aside.has(phase.id))) return null;
  let terminalError = null;
  try { checkTerminalPhaseEvidence(root, state); } catch (error) { terminalError = error.message; }
  const delivery = state.deliveryReview;
  return {
    terminalError,
    trackedClean: Boolean(headTree) && staged === headTree && !unstaged.length,
    delivery: {
      valid: Boolean(headTree) && proofVerdict(root, state, { kind: 'delivery', tree: headTree }).valid,
      failedOnHead: delivery?.status === 'fail' && delivery.candidate === headTree,
    },
  };
}
