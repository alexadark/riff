import { namesPath } from '../core/paths.mjs';
import { stoppedWorkText } from '../gates.mjs';
import { dependentsOf, selectParallelBatch, selectReadyPhase, setAsidePhases } from '../phase-selection.mjs';
import { reviewsFor, workerFor } from '../routing.mjs';
import { DRIVER_SILENCE_MS } from '../run.mjs';

// The transition table of a run (docs/specs/data-contracts.md, D-007): one entry per row, in the contract's
// order (T-24 comes after the two end-of-run rows, before T-22). `decide(facts)` tries each row and returns the
// action of the first one whose condition holds. It reads only the facts (riff/lib/pilot/facts.mjs): no clock, no
// chance, no file, no write. The same facts always give the same action.
//
// A row returns null when its condition doesn't hold, or `{ phase, command, reason }` (and `action` when the
// row may answer with another action, such as a `stop` when the command it would name is bound to refuse).
// `command` is the argument list of the `riff` command to run, or null when the agent acts itself.
// A row whose part of the contract a later version builds holds only on facts this version never reads, and
// then stops with a reason that names what is missing.
//
// Who drives the run and which detached jobs it has come from the facts too (`driver`, `jobs`): the clock and the
// processes are read there, so the table stays a pure function.
//
// Background reviews (P-022, riff/references/background-reviews.md): with `review_mode: background`, T-13 starts
// the review of an eligible phase detached (`review-detached`) once, then the table moves on to the commit (T-16)
// and the completion; a running background review is waited for (T-03) only when nothing else of the run is ready,
// and its verdict is recorded (T-04) between phases, when no phase is active.

const TERMINAL = new Set(['completed', 'skipped']);

const runOpen = (facts) => Boolean(facts.state.runs?.current);
const ordered = (list) => [...list].sort();

// Active phases, the lead of the wave first, then the others in roadmap order.
function activePhases(facts) {
  const active = facts.state.phases.filter((phase) => phase.status === 'active');
  const lead = facts.state.activeWave?.phase;
  return [...active.filter((phase) => phase.id === lead), ...active.filter((phase) => phase.id !== lead)];
}

// Phases waiting for a batch worktree's record to come back are not offered for activation here.
function selectable(facts) {
  const pending = new Set(facts.pendingIntegration.map((entry) => entry.phase));
  return facts.state.phases.filter((phase) => !pending.has(phase.id));
}

const readyPhase = (facts) => selectReadyPhase(selectable(facts));

// The first active phase for which `check` returns a result.
function eachActive(facts, check) {
  for (const phase of activePhases(facts)) {
    const result = check(phase, facts.phases[phase.id]);
    if (result) return result;
  }
  return null;
}

// ---------- The candidate of an active phase ----------

// A phase may own the whole tree, written `.`.
const ownedPath = (entry) => String(entry).replace(/^(\.\/)+/, '').replace(/\/+$/, '');
const wholeTree = (entry) => ['', '.'].includes(ownedPath(entry));
const insidePath = (file, entry) => wholeTree(entry) || file === ownedPath(entry) || file.startsWith(`${ownedPath(entry)}/`);

// Files outside the owned paths that a contract decision recorded for the phase names (`riff wave decision PHASE
// --type contract --note "..."`) as a whole path (core/paths.mjs, namesPath, which the stop commands use too): the
// reason the phase needs them is recorded, so they belong to its candidate.
const explained = (facts, phase) => facts.phases[phase.id].changed.filter((file) => (phase.decisions ?? [])
  .some((decision) => decision.type === 'contract' && namesPath(decision.note, file)));

// The paths a validation declares: the owned paths of every active phase when each declares some (a batch shares
// one candidate), with the paths the phase's last validation declared (a batch member completed since) and the files
// a contract decision explains; else the files the candidate changed since the phase started.
function scopePaths(facts, phase) {
  const active = activePhases(facts);
  if (!active.every((item) => item.owns?.length)) return ordered(facts.phases[phase.id].changed);
  return ordered([...new Set([...active.flatMap((item) => item.owns), ...(phase.allowedPaths ?? []), ...explained(facts, phase)])]);
}

// The paths `wave validate` is given. It refuses `.`: a phase that owns the whole tree declares the top-level
// entries its candidate changed instead.
function validationPaths(facts, phase) {
  const scope = scopePaths(facts, phase);
  return scope.some(wholeTree) ? ordered([...new Set(facts.phases[phase.id].changed.map((file) => file.split('/')[0]))]) : scope;
}

// Why the staged tree isn't a candidate of this phase yet, or null when it is one.
function candidateProblem(facts, phase) {
  const changed = facts.phases[phase.id].changed;
  if (facts.git.unstaged.length) return `tracked files have unstaged changes (${facts.git.unstaged.slice(0, 10).join(', ')}): stage the ones that belong to the phase and restore the others`;
  const mine = phase.owns?.length ? changed.filter((file) => phase.owns.some((entry) => insidePath(file, entry))) : changed;
  if (!mine.length) return null;
  const scope = scopePaths(facts, phase);
  const outside = changed.filter((file) => !scope.some((entry) => insidePath(file, entry)));
  // scopePaths holds the files a contract decision explains, so they are not outside.
  if (outside.length) return `the staged candidate changes files outside the owned paths of the active phases (${outside.slice(0, 10).join(', ')}): unstage them or record why the phase needs them`;
  return null;
}

const hasCandidate = (facts, phase) => {
  const changed = facts.phases[phase.id].changed;
  return phase.owns?.length ? changed.some((file) => phase.owns.some((entry) => insidePath(file, entry))) : changed.length > 0;
};

// A validation failed on the staged tree: 'retry' while the one targeted correction is unused, 'correct' once it is
// recorded after this failure, 'spent' when the validation failed again after it. Null without such a failure.
// In an enrolled project 'retry' also holds once the candidate changed: `wave validate` refuses a corrected
// candidate until the correction is recorded.
function validationFailure(facts, phase) {
  const validation = phase.validation;
  if (validation?.status !== 'fail') return null;
  const unused = Number(phase.attempts ?? 0) < 1;
  if (validation.candidate !== facts.git.staged) return unused && facts.discovery.enrolled ? 'retry' : null;
  if (unused) return 'retry';
  const retryAt = facts.phases[phase.id].retryAt;
  return retryAt && String(retryAt) > String(validation.at) ? 'correct' : 'spent';
}

const requiredTypes = (facts, phase) => reviewsFor(phase, facts).types;

// A required review that holds for the staged tree, or that runs in the background for it.
const reviewHolds = (review) => review.valid || review.pending === true;

// Nothing of the run is ready besides waiting: no active phase, no ready phase, nothing to integrate or synchronize.
const idle = (facts) => !activePhases(facts).length && !readyPhase(facts) && !facts.pendingIntegration.length && !facts.roadmap.changed;

// Review types whose proof doesn't hold for the staged tree and whose round limit is reached.
const typesAtLimit = (facts, phase) => requiredTypes(facts, phase).filter((type) => {
  const review = facts.phases[phase.id].reviews[type];
  return !review.valid && review.failedRounds >= facts.maxFailedRounds;
});

const committed = (facts, phase) => facts.git.staged === facts.git.headTree && facts.git.head !== phase.baseCommit
  && facts.phases[phase.id].headProof === null;

function workerAction(action, facts, phase, reason, command = null) {
  return { action, phase: phase.id, ...workerFor(action, phase, facts), command, reason };
}

const stop = (reason) => ({ action: 'stop', phase: null, command: null, reason });

// ---------- Rows ----------

export const ROWS = [
  {
    id: 'T-01',
    action: 'stop',
    when: (facts) => (facts.errors.length ? stop(facts.errors.join('; ')) : null),
  },
  {
    id: 'T-02',
    action: 'stop',
    when: (facts) => {
      const driver = facts.driver;
      if (!driver?.alive || driver.caller !== 'other') return null;
      return stop(`Run ${facts.state.runs.current.id} is driven by session ${driver.session} (${driver.host ?? 'host not named'}, process ${driver.pid}), last active at ${driver.heartbeatAt}. Don't drive it from this session: it is taken over once that session ends or stays silent for ${DRIVER_SILENCE_MS / 60_000} minutes.`);
    },
  },
  {
    id: 'T-03',
    action: 'wait',
    // In this version every detached job works on the active candidate or on the delivery, so nothing else of the
    // run is ready while one runs. Waiting starts nothing: the status command waits and prints the job's result.
    when: (facts) => {
      // A background review holds nothing while the run has other work.
      const job = facts.jobs.find((entry) => entry.status === 'running' && (!entry.background || idle(facts)));
      if (!job) return null;
      const [phase = null] = job.phases;
      if (job.background) {
        return { phase, command: ['finish', '--wait-reviews'], reason: `The ${job.types.join(' and ')} review of ${job.phases.join(', ')} runs in the background since ${job.startedAt}, and nothing else of the run is ready. Wait for it: the command waits for the background reviews of the run and records how long the build waited.` };
      }
      const what = job.kind === 'validation' ? `validation of ${phase}` : `${job.types.join(' and ')} review${job.phases.length ? ` of ${job.phases.join(', ')}` : ''}`;
      const command = job.kind === 'validation' ? ['wave', 'validate', phase, '--status', '--wait'] : ['review', 'status', '--wait', ...(phase ? ['--phase', phase] : [])];
      return { phase, command, reason: `The ${what} started at ${job.startedAt} is still running detached, and nothing else of the run is ready meanwhile. Wait for it and don't start it again: the command waits for it to end and prints its result.` };
    },
  },
  {
    id: 'T-04',
    action: 'record',
    when: (facts) => {
      // A background verdict is recorded between phases: a failed one appends a correction phase to the roadmap.
      const between = !activePhases(facts).length;
      const job = facts.jobs.find((entry) => entry.status === 'finished' && !entry.recorded && (!entry.background || between));
      if (!job) {
        const [lost] = between ? facts.lostReviews ?? [] : [];
        return lost ? stop(`The ${lost.types.join(' and ')} review of ${lost.phase}, which ran in the background, ended without a verdict (riff review status --phase ${lost.phase} shows why), and a completed phase can't be reviewed again. The owner decides: add a correction phase with generated: true and corrects: ${lost.phase} (add-phase skill), whose completion covers it.`) : null;
      }
      const { phase, type, text, argv } = job.record;
      const what = `${type} review${phase ? ` of ${phase}` : ''}`;
      if (job.background) return { phase, command: argv, reason: `The ${what} ran in the background and finished: record its verdict on the tree it reviewed. A pass attaches the receipt; a failure appends a correction phase to ROADMAP.yaml. The review isn't run again.` };
      return { phase, command: argv, reason: argv
        ? `The detached ${what} finished and its result isn't recorded: record it with the command it printed, unchanged. The review isn't run again.`
        : `The detached ${what} finished and its result isn't recorded: fill the placeholders of its record command from its findings, then run it (${text}). The review isn't run again.` };
    },
  },
  {
    id: 'T-05',
    action: 'sync',
    when: (facts) => {
      if (facts.roadmap.refused) return stop(`ROADMAP.yaml changed in a way riff wave sync refuses: ${facts.roadmap.refused}`);
      if (facts.roadmap.changed) return { phase: null, command: ['wave', 'sync'], reason: 'ROADMAP.yaml differs from the phases RIFF holds: synchronize them before anything else.' };
      const [generated] = facts.roadmap.generatedStaged ?? [];
      if (generated && !activePhases(facts).length) return { action: 'commit', phase: generated, command: null, reason: `ROADMAP.yaml holds the correction phase ${facts.roadmap.generatedStaged.join(', ')} that a failed background review appended, staged and synchronized: commit it alone before the next activation.` };
      return null;
    },
  },
  {
    id: 'T-06',
    action: 'stop',
    when: (facts) => (facts.discovery.enrolled && facts.discovery.error
      ? stop(`The dossier doesn't pass riff discovery check: ${facts.discovery.error}. Snapshot and review the dossier first.`)
      : null),
  },
  {
    id: 'T-07',
    action: 'preflight',
    when: (facts) => {
      if (!facts.contract?.accessesForUnfinished || !readyPhase(facts)) return null;
      const { state, missing } = facts.access;
      if (state === 'missing') return stop(`riff preflight found accesses missing: ${missing.join(', ')}. The owner provides them; run riff preflight again once they are there.`);
      // A refused activation re-tests every access; before a run opens, so does a project that never tested them.
      if (state === 'refused' || (state === 'unknown' && !runOpen(facts))) {
        return { phase: null, command: ['preflight'], reason: state === 'refused'
          ? `The last activation was refused for missing accesses (${missing.join(', ')}): test every access of the unfinished phases.`
          : 'No run is open and the accesses of the run contract have not been tested: test every access of the unfinished phases.' };
      }
      return null;
    },
  },
  {
    id: 'T-08',
    action: 'resume',
    when: (facts) => {
      const legacy = eachActive(facts, (phase) => (phase.baseCommit ? null
        : { phase: phase.id, command: ['wave', 'resume', phase.id], reason: `${phase.id} is active without a recorded starting point: resume it to record one before any validation.` }));
      if (legacy) return legacy;
      // Only a caller that can tell its session can take the run over; one that can't goes on as before.
      const [lead] = activePhases(facts);
      const driver = facts.driver;
      if (!lead || !driver || driver.alive || driver.caller !== 'other') return null;
      const gone = driver.session ? `its driver, session ${driver.session} (process ${driver.pid}), is gone or silent since ${driver.heartbeatAt}` : 'no session drives it';
      return { phase: lead.id, command: ['wave', 'resume', lead.id], reason: `Run ${facts.state.runs.current.id} has ${lead.id} active and ${gone}: resume ${lead.id} from this session, which takes the run over, then carry on.` };
    },
  },
  {
    id: 'T-09',
    action: 'activate',
    when: (facts) => {
      const active = activePhases(facts);
      // The members of a batch are activated one after another, before any of them starts its work.
      const started = active.some((phase) => phase.expectRed || phase.validation || facts.phases[phase.id].changed.length);
      if (started) return null;
      const batch = selectParallelBatch(selectable(facts));
      const next = batch.find((phase) => phase.status === 'ready');
      if (!next) return null;
      const members = batch.map((phase) => phase.id);
      return { phase: next.id, command: ['wave', 'activate', next.id], reason: members.length > 1
        ? `${members.join(', ')} can run as one batch (owned paths don't overlap): activate ${next.id}${active.length ? '' : ', then the others'}.`
        : `${next.id} is the next ready phase: activate it.` };
    },
  },
  {
    id: 'T-10',
    action: 'expect-red',
    when: (facts) => eachActive(facts, (phase, observed) => (!phase.expectRed && observed.verify.commands > 0
      ? { phase: phase.id, command: ['wave', 'validate', phase.id, '--expect-red'], reason: `Run the verify commands of ${phase.id} before the work, so each is seen failing first.` }
      : null)),
  },
  {
    id: 'T-11',
    action: 'build',
    when: (facts) => eachActive(facts, (phase, observed) => {
      // The work of a phase set aside never goes into the commit of the others (gates.mjs, stoppedWorkInCandidate).
      const [stopped] = facts.stoppedWork ?? [];
      if (stopped) return workerAction('build', facts, phase, `${phase.id} has no candidate to commit yet: ${stoppedWorkText(stopped)}. The remaining candidate is then validated and reviewed again.`);
      const failure = validationFailure(facts, phase);
      if (failure === 'retry') {
        // `wave retry` records the one targeted correction against the phase's own failed validation.
        return workerAction('fix', facts, phase, `The validation of ${phase.id} failed (${phase.validation.summary}). Record the one targeted correction with this command, then correct the phase and stage the fix.`, ['wave', 'retry', phase.id, '--reason', 'targeted correction of the failed validation']);
      }
      if (failure === 'correct') return workerAction('fix', facts, phase, `Correct the failed validation of ${phase.id} (${phase.validation.summary}) and stage the fix; the targeted correction is recorded.`);
      if (!failure) {
        const failed = requiredTypes(facts, phase).find((type) => observed.reviews[type].failedOnStaged && observed.reviews[type].failedRounds < facts.maxFailedRounds);
        if (failed) return workerAction('fix', facts, phase, `The ${failed} review failed on this candidate (round ${observed.reviews[failed].failedRounds} of ${facts.maxFailedRounds}): correct its blocking findings and stage the fix.`);
      }
      if (failure || observed.validation.valid) return null;
      const problem = candidateProblem(facts, phase);
      if (problem) return workerAction('build', facts, phase, `${phase.id} has no candidate to validate yet: ${problem}.`);
      if (!hasCandidate(facts, phase)) {
        const batch = activePhases(facts).length > 1 ? ' It shares one candidate with the other active phases.' : '';
        return workerAction('build', facts, phase, `Build ${phase.id} (${phase.title || phase.id}) until each done_when line holds, then stage the complete candidate.${batch}`);
      }
      return null;
    }),
  },
  {
    id: 'T-12',
    action: 'validate',
    when: (facts) => eachActive(facts, (phase, observed) => {
      // A review binds to a validation of this exact tree; a planning-only difference is enough for the commit alone.
      const reviewMissing = requiredTypes(facts, phase).some((type) => !reviewHolds(observed.reviews[type]));
      if (observed.validation.valid && !(reviewMissing && !observed.validation.exact)) return null;
      if (validationFailure(facts, phase) || !hasCandidate(facts, phase) || candidateProblem(facts, phase)) return null;
      const paths = JSON.stringify(validationPaths(facts, phase));
      const command = ['wave', 'validate', phase.id, '--run', '--paths', paths];
      if (!observed.verify.commands) return { phase: phase.id, command: null, reason: `No verify line of ${phase.id} is a command: run riff wave validate ${phase.id} --run --command '[...]' --paths '${paths}' with the check that proves it.` };
      if (observed.verify.neverRed.length) return { phase: phase.id, command: null, reason: `Verify line(s) of ${phase.id} were never seen failing (${observed.verify.neverRed.join(', ')}): run ${['riff', ...command].join(' ')} --already-green REASON with why they could not fail before the work.` };
      return { phase: phase.id, command, reason: `Validate the staged candidate of ${phase.id}: RIFF runs its verify commands and guardrails.` };
    }),
  },
  {
    id: 'T-13',
    action: 'review',
    when: (facts) => {
      const missing = (phase) => {
        const observed = facts.phases[phase.id];
        if (!observed.validation.exact || validationFailure(facts, phase)) return [];
        return requiredTypes(facts, phase).filter((type) => {
          const review = observed.reviews[type];
          return !reviewHolds(review) && !review.failedOnStaged && review.failedRounds < facts.maxFailedRounds;
        });
      };
      const needing = activePhases(facts).map((phase) => ({ phase, types: missing(phase) })).filter((entry) => entry.types.length);
      if (!needing.length) return null;
      // Phases of a batch that need the same reviews are reviewed in one call.
      const { types } = needing[0];
      const ids = needing.filter((entry) => entry.types.join() === types.join()).map((entry) => entry.phase.id);
      // review_mode background: an eligible review starts detached once; its job then counts as pending. A
      // security review is always waited for, also when only a sensitive path asked for it.
      if (!types.includes('security') && ids.every((id) => facts.phases[id].background === true)) {
        return { action: 'review-detached', phase: ids[0], command: ['review', 'run', '--type', types.join(','), '--phase', ids.join(','), '--detach'],
          reason: `The candidate of ${ids.join(', ')} is validated and its ${types.join(' and ')} review runs in the background (review_mode background): start it without waiting. Then commit and complete the phase; RIFF records the verdict when the review ends.` };
      }
      return { phase: ids[0], command: ['review', 'run', '--type', types.join(','), '--phase', ids.join(',')],
        reason: `The candidate of ${ids.join(', ')} is validated and needs its ${types.join(' and ')} review: run the reviewer, then record each artifact with the command it prints.` };
    },
  },
  {
    id: 'T-14',
    action: 'accept-best-attempt',
    // DEC-004: at the round limit, a run contract that keeps the best attempt (its default) accepts the candidate
    // with the fewest blocking findings. The plan (review/rounds.mjs) refuses a CRITICAL or a security HIGH
    // finding (DEC-018) and a candidate it can't restore; T-15 then sets the phase aside. No run contract: park.
    when: (facts) => eachActive(facts, (phase, observed) => {
      const plan = observed.bestAttempt;
      if (facts.contract?.onReviewLimit !== 'best-attempt' || !plan || validationFailure(facts, phase)) return null;
      if (plan.problem?.kind === 'unstaged') return stop(`${phase.id} is at its review round limit and its best attempt can't be restored yet: ${plan.problem.reason}.`);
      if (plan.problem) return null;
      const open = plan.findings.length;
      const rounds = plan.rounds.map((entry) => `${entry.type} round ${entry.round}`).join(', ');
      return { phase: phase.id, command: ['wave', 'complete', phase.id, '--best-attempt'],
        reason: `The ${plan.types.join(' and ')} review of ${phase.id} reached its round limit and the run contract keeps the best attempt: restore the candidate of ${rounds}${plan.candidate === facts.git.staged ? ' (the staged one)' : ''}, record its ${open} blocking finding(s) as residual risks and one question for the final report. Then commit and complete it.` };
    }),
  },
  {
    id: 'T-15',
    action: 'set-aside',
    when: (facts) => eachActive(facts, (phase, observed) => {
      const limited = typesAtLimit(facts, phase);
      let reason = validationFailure(facts, phase) === 'spent' ? 'validation failed again after the targeted correction'
        : limited.length ? `${limited.join(' and ')} review reached its round limit (${Math.max(...limited.map((type) => observed.reviews[type].failedRounds))} of ${facts.maxFailedRounds})` : null;
      if (!reason) return null;
      if (limited.length && observed.bestAttempt?.problem) reason += `; best attempt refused: ${observed.bestAttempt.problem.reason}`;
      const dependents = dependentsOf(facts.state.phases, phase.id);
      return { phase: phase.id, command: ['wave', 'park', phase.id, '--kind', 'validation-failure', '--reason', reason],
        reason: `${phase.id}: ${reason}. Set it aside${dependents.length ? ` with the phases that depend on it (${dependents.join(', ')})` : ''}: the run goes on with the other ready phases, and the final report lists it for the owner.` };
    }),
  },
  {
    id: 'T-16',
    action: 'commit',
    when: (facts) => {
      const active = activePhases(facts);
      if (!active.length || facts.git.staged === facts.git.headTree) return null;
      const proven = active.every((phase) => {
        const observed = facts.phases[phase.id];
        return observed.stagedProof === null && observed.validation.valid && requiredTypes(facts, phase).every((type) => reviewHolds(observed.reviews[type]));
      });
      if (!proven) return null;
      const ids = active.map((phase) => phase.id);
      return { phase: ids[0], command: null, reason: `Validation and the required reviews hold for the staged candidate of ${ids.join(', ')}: commit it (the pre-commit gate checks the same proof).` };
    },
  },
  {
    id: 'T-17',
    action: 'improve',
    when: (facts) => eachActive(facts, (phase, observed) => {
      if (!committed(facts, phase) || !observed.improvementNeeded) return null;
      const file = `${facts.stateDir}/improvements-${phase.id}.json`;
      return { phase: phase.id, command: ['improve', 'record', '--phase', phase.id, '--file', file],
        reason: `${phase.id} is the last open phase: write zero to three improvement proposals for the whole version to ${file} as a JSON array (an empty array is valid), then record them.` };
    }),
  },
  {
    id: 'T-18',
    action: 'complete',
    when: (facts) => eachActive(facts, (phase) => {
      if (!committed(facts, phase)) return null;
      // Completion of an enrolled project also refuses while a blocking observation is pending.
      if (facts.observationError) return stop(`${phase.id} is committed, but riff wave complete refuses: ${facts.observationError}. Correct it, or review it with riff observations review, then complete.`);
      return { phase: phase.id, command: ['wave', 'complete', phase.id, '--commit', 'HEAD'], reason: `The commit at HEAD holds the proven candidate of ${phase.id}: complete it.` };
    }),
  },
  {
    id: 'T-19',
    action: 'integrate',
    when: (facts) => {
      const [entry] = facts.pendingIntegration;
      if (!entry) return null;
      if (!entry.merged) return { phase: entry.phase, command: null, reason: `${entry.phase} was completed in the worktree ${entry.worktree}: merge branch ${entry.branch ?? '(detached)'} into the current branch, then import its record.` };
      return { phase: entry.phase, command: ['state', 'import', '--from', entry.worktree, '--phase', entry.phase], reason: `${entry.phase} was completed in the worktree ${entry.worktree} and its commit is merged: import its record.` };
    },
  },
  {
    id: 'T-20',
    action: 'delivery-review',
    when: (facts) => {
      const end = finishedRun(facts);
      if (!end || end.delivery.valid) return null;
      if (end.delivery.failedOnHead) return stop('The delivery review failed on this tree: add a correction phase for its findings (add-phase skill), then build it.');
      return { phase: null, command: ['review', 'run', '--type', 'delivery'], reason: `Every phase is finished${asideText(facts)}: review the whole delivery, then record the artifact with the command it prints.` };
    },
  },
  {
    id: 'T-21',
    action: 'final-report',
    when: (facts) => {
      const end = finishedRun(facts);
      if (!end?.delivery.valid) return null;
      const open = (facts.state.deferred ?? []).filter((entry) => entry.status === 'open' || entry.status === 'fail').length;
      return { phase: null, command: ['finish', '--check'], reason: `Every phase is finished${asideText(facts)} and the delivery review holds: run riff finish --check, which writes the final report and closes the run.${open ? ` ${open} deferred check(s) are still open: finish --check lists them and passes once each is resolved.` : ''}` };
    },
  },
  {
    id: 'T-24',
    action: 'stop',
    // Every phase left waits for the deferred queue (riff/references/deferred.md): only a resolved entry frees it.
    when: (facts) => {
      if (!runOpen(facts) || activePhases(facts).length || readyPhase(facts) || facts.pendingIntegration.length) return null;
      const held = heldByDeferred(facts);
      if (!held) return null;
      const queue = new Map((facts.state.deferred ?? []).map((entry) => [entry.id, entry]));
      const entries = [...new Set([...held.values()].flatMap((ids) => [...ids]))].sort().map((id) => {
        const entry = queue.get(id);
        const phases = [...held].filter(([, ids]) => ids.has(id)).map(([phase]) => phase);
        return `${id} (${entryState(entry)}) holds back ${phases.join(', ')}${entry?.check ? `: ${entry.check}` : ''}.`;
      });
      const aside = asideList(facts);
      return stop(`Every phase left is held back by the deferred queue. ${entries.join(' ')}${aside.length ? ` Set aside for this run: ${aside.join('; ')}.` : ''} Once an entry's check is done, resolve it with riff deferred resolve ID --evidence FILE --status pass|fail: a passed entry frees the phases it holds back, and the run goes on with them. riff finish --check refuses while an entry is open or failed.`);
    },
  },
  {
    id: 'T-22',
    action: 'stop',
    when: (facts) => {
      if (runOpen(facts) || activePhases(facts).length || readyPhase(facts)) return null;
      const unfinished = facts.state.phases.filter((phase) => !TERMINAL.has(phase.status));
      return stop(unfinished.length ? `No run is open and no phase is ready: ${describe(unfinished)}.` : 'No run is open and the roadmap is complete.');
    },
  },
  {
    id: 'T-23',
    action: 'stop',
    when: (facts) => {
      const unfinished = facts.state.phases.filter((phase) => !TERMINAL.has(phase.status));
      const why = facts.end?.terminalError ?? (facts.end && !facts.end.trackedClean ? 'the tracked files differ from HEAD after the last phase'
        : facts.end?.untracked?.length ? `untracked files are left after the last phase (${facts.end.untracked.slice(0, 5).join(', ')}${facts.end.untracked.length > 5 ? ', ...' : ''}): commit them, remove them or ignore them before riff finish --check` : null);
      return { ...stop(`No row of the table covers this state${unfinished.length ? `: ${describe(unfinished)}` : ''}${why ? `; ${why}` : ''}. Nothing was guessed.`), facts: summary(facts) };
    },
  },
];

// The end of a run: open, nothing active, nothing ready, every phase finished or set aside, the finished ones
// with intact proof, and HEAD clean with no untracked file, as riff finish --check requires.
function finishedRun(facts) {
  if (!runOpen(facts) || activePhases(facts).length || readyPhase(facts) || !facts.end) return null;
  const aside = setAsidePhases(facts.state.phases);
  if (facts.state.phases.some((phase) => !TERMINAL.has(phase.status) && !aside.has(phase.id))) return null;
  return facts.end.terminalError || !facts.end.trackedClean || facts.end.untracked?.length ? null : facts.end;
}

// How T-24 names a deferred entry's state and what it needs.
function entryState(entry) {
  if (!entry) return 'not in the queue';
  if (entry.status === 'fail') return `failed, needs a correction before it can pass; needs ${entry.needs}`;
  return `${entry.status}, needs ${entry.needs}`;
}

// The phases set aside for the run, one text per stopped phase with the phases set aside with it.
function asideList(facts) {
  const aside = setAsidePhases(facts.state.phases);
  return facts.state.phases.filter((phase) => aside.get(phase.id) === phase.id).map((phase) => {
    const dependents = [...aside].filter(([id, cause]) => cause === phase.id && id !== phase.id).map(([id]) => id);
    return `${phase.id} ${phase.status} (${phase.blockerKind})${dependents.length ? ` with ${dependents.join(', ')}` : ''}`;
  });
}

// The phases set aside for the run, for the reasons of the end rows.
function asideText(facts) {
  const stopped = asideList(facts);
  return stopped.length ? ` or set aside (${stopped.join('; ')})` : '';
}

// When every phase that is neither finished nor set aside (the rule of the end of a run, finishedRun) is held back
// by an open or failed entry of the deferred queue: a map from each of them to the ids of the entries that hold it.
// A phase is held directly when selection leaves it out for an entry (`deferredBlockedBy`, written by
// riff/lib/deferred.mjs), or through a dependency on a held phase, with that phase's entries. Null otherwise.
function heldByDeferred(facts) {
  const aside = setAsidePhases(facts.state.phases);
  const left = facts.state.phases.filter((phase) => !TERMINAL.has(phase.status) && !aside.has(phase.id));
  const held = new Map(left.filter((phase) => phase.deferredBlockedBy?.length).map((phase) => [phase.id, new Set(phase.deferredBlockedBy)]));
  if (!held.size) return null;
  for (let grew = true; grew;) {
    grew = false;
    for (const phase of left) {
      const entries = held.get(phase.id) ?? new Set();
      const size = entries.size;
      for (const dependency of phase.depends_on ?? []) for (const id of held.get(dependency) ?? []) entries.add(id);
      if (entries.size !== size) { held.set(phase.id, entries); grew = true; }
    }
  }
  return left.every((phase) => held.has(phase.id)) ? new Map(left.map((phase) => [phase.id, held.get(phase.id)])) : null;
}

function describe(phases) {
  return phases.map((phase) => `${phase.id} ${phase.status}${phase.blockerKind ? ` (${phase.blockerKind})` : ''}`).join(', ');
}

// The facts a stop shows: what the table read, without the bulk of the state.
function summary(facts) {
  return {
    run: facts.state.runs?.current?.id ?? null,
    phases: Object.fromEntries(facts.state.phases.map((phase) => [phase.id, phase.status])),
    active: activePhases(facts).map((phase) => phase.id),
    git: { head: facts.git.head, head_tree: facts.git.headTree, staged: facts.git.staged, unstaged: facts.git.unstaged },
    pending_integration: facts.pendingIntegration.map((entry) => entry.phase),
    end: facts.end,
  };
}

// The action of the first row whose condition holds: `{ row, action, phase, role, profile, brief, command, reason }`,
// plus `facts` for a stop on a state no row covers. Only `build` and `fix` carry the worker routing chose.
export function decide(facts) {
  for (const row of ROWS) {
    const result = row.when(facts);
    if (!result) continue;
    const action = result.action ?? row.action;
    const worker = ['build', 'fix'].includes(action) ? result : {};
    return {
      row: row.id, action, phase: result.phase ?? null, role: worker.role ?? null, profile: worker.profile ?? null, brief: worker.brief ?? null,
      command: result.command ?? null, reason: result.reason, ...(result.facts ? { facts: result.facts } : {}),
    };
  }
  throw new Error('the last row of the table always holds');
}
