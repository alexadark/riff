import { spawnSync } from 'node:child_process';
import { optionRequired, run } from '../core/cli.mjs';
import { baseline, candidateTree } from '../core/git.mjs';
import { activePhases, addDecision, markPhase, phaseById, saveState, selectPhase, TERMINAL_PHASE_STATES } from '../core/state.mjs';
import { discoveryGate, proofVerdict } from '../gates.mjs';
import { canRunBeside } from '../phase-selection.mjs';
import { reviewLimits } from '../review/rounds.mjs';
import { callerOf, currentRun, driverRefusal, ensureRun } from '../run.mjs';
import { completePhase } from './complete.mjs';
import { checkoutRecord } from './park.mjs';

// Resuming drives the run: another session that holds it, alive and recently active, refuses the resume and is
// named. Otherwise the resumed run is opened when none is open, and a session that can tell who it is becomes its
// driver when the run has no live one (riff/lib/run.mjs).
export function main({ root, state, options }) {
  const requested = options._[0];
  discoveryGate(root, state);
  const caller = callerOf(currentRun(state)?.driver ?? null);
  const refusal = driverRefusal(state, caller);
  if (refusal) throw new Error(refusal);
  if (requested) {
    const resumable = phaseById(state, requested);
    if (['parked', 'blocked', 'awaiting_human'].includes(resumable.status)) {
      const active = activePhases(state).filter((item) => item.id !== resumable.id);
      if (active.length && !canRunBeside(resumable, active)) throw new Error(`phase ${active[0].id} is active; resume or park it first`);
      const reason = optionRequired(options, 'reason');
      discoveryGate(root, state);
      resumable.attempts = 0;
      // A resume records the owner's decision and allows one more round per review type, never a fresh
      // count: repeated resumes cannot turn the round cap into an endless loop.
      const maxFailed = reviewLimits(root).maxFailedRounds;
      for (const record of Object.values(resumable.reviewRounds ?? {})) {
        if (record?.failed >= maxFailed) { record.resetAtRound = Number(record.total ?? record.failed); record.failed = maxFailed - 1; }
      }
      if (resumable.reviewRounds) addDecision(resumable, { note: reason, source: `resume from ${resumable.status}` });
      resumable.baseCommit ??= baseline(root);
      // The checkout at the resume isn't the phase's work, except the files riff wave restore put back.
      const kept = resumable.keptWork;
      resumable.checkoutAtStart = checkoutRecord(root, kept?.restored?.files ?? []);
      ensureRun(root, state, caller);
      markPhase(root, state, resumable, 'active', reason);
      process.stdout.write(`Resumed ${requested}.\n${kept?.ref && !kept.restored ? `Its work is kept at ${kept.ref}: put it back with riff wave restore ${requested}\n` : ''}`);
      return;
    }
  }
  const phase = selectPhase(state, requested);
  if (phase?.status === 'active') {
    const before = JSON.stringify(state.runs ?? null);
    ensureRun(root, state, caller);
    if (!phase.baseCommit || JSON.stringify(state.runs) !== before) {
      phase.baseCommit ??= baseline(root);
      saveState(root, state);
    }
  }
  if (!phase) {
    const unfinished = state.phases.filter((item) => !TERMINAL_PHASE_STATES.has(item.status));
    process.stdout.write(unfinished.length ? 'No phase is ready. RIFF will follow dependencies automatically; inspect only recorded hard blockers.\n' : 'Roadmap complete.\n');
    return;
  }
  if (phase.status === 'active') {
    const headResult = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: root, encoding: 'utf8' });
    const head = headResult.status === 0 ? headResult.stdout.trim() : null;
    const tree = head ? run('git', ['rev-parse', 'HEAD^{tree}'], { cwd: root }) : null;
    const clean = !run('git', ['status', '--porcelain'], { cwd: root });
    // HEAD holds the validated candidate, or differs from it only in planning documents: completion then
    // applies the gates and says what is missing.
    const validated = head && phase.validation?.candidate && proofVerdict(root, state, { kind: 'validation', phase, tree }).tree === phase.validation.candidate;
    if (validated && head !== phase.baseCommit && clean) {
      // Complete only through the same validation/review gates as normal delivery.
      try { completePhase(root, state, phase, 'HEAD'); return; }
      catch (error) { process.stdout.write(`Recovery needs attention: ${error.message}\n`); }
    }
    const candidate = candidateTree(root);
    const evidenceCurrent = proofVerdict(root, state, { kind: 'validation', phase, tree: candidate }).valid;
    process.stdout.write(`Recovery: preserved working tree and index; ${evidenceCurrent ? 'validation evidence matches the staged candidate' : 'validate the candidate before delivery'}.\n`);
  }
  process.stdout.write(`${JSON.stringify(phase, null, 2)}\n`);
}
