import { now } from './core/cli.mjs';
import { event } from './core/events.mjs';
import { isLockBusy, withLockRetry, withLockWithin } from './core/lock.mjs';
import { readState, saveState } from './core/state.mjs';

// The run (docs/specs/data-contracts.md, D-003): state key `runs`, added here when the first run opens.
// `wave activate` opens a run when none is open and otherwise continues it; a passing `riff finish --check`
// or `riff run close` closes it. IDs count up and are never reused. The driver fields and the heartbeat stay
// null until a later phase fills them.

const SKIPPED_AFTER_TIMEOUT = 'skipped-after-timeout';

export function currentRun(state) {
  return state?.runs?.current ?? null;
}

export function lastRunId(state) {
  return Number(state?.runs?.last_id) || 0;
}

const runId = (number) => `R-${String(number).padStart(4, '0')}`;

// Opens a run when none is open and returns the open one. The caller holds the lock and saves the state.
export function ensureRun(root, state) {
  if (currentRun(state)) return state.runs.current;
  const number = lastRunId(state) + 1;
  state.runs = { ...(state.runs ?? {}), current: { id: runId(number), started_at: now(), driver: null, heartbeat_at: null, skipped_reviewers: {}, review_counts: {} }, last_id: number };
  event(root, 'run_started', { id: state.runs.current.id, driver: null });
  return state.runs.current;
}

// Closes the open run, if any, and returns it. The caller holds the lock and saves the state.
export function closeRun(root, state) {
  const run = currentRun(state);
  if (!run) return null;
  state.runs.current = null;
  event(root, 'run_finished', { id: run.id, counts: run.review_counts ?? {}, skipped: run.skipped_reviewers ?? {} });
  return run;
}

// For callers that don't hold the lock: take it, close the open run and save.
export function closeOpenRun(root) {
  return withLockRetry(root, () => {
    const state = readState(root);
    const run = closeRun(root, state);
    if (run) saveState(root, state);
    return run;
  });
}

// Changes the open run under the lock; nothing happens when no run is open.
// A review that finished while another command holds the lock keeps its verdict: the count is skipped
// (a per-run budget may then pass by one) and an event says so.
function updateRun(root, change) {
  try {
    withLockWithin(root, 2_000, () => {
      const state = readState(root);
      const run = currentRun(state);
      if (!run) return;
      change(run);
      saveState(root, state);
    });
  } catch (error) {
    if (!isLockBusy(error)) throw error;
    event(root, 'run_update_skipped', { reason: 'lock busy' });
  }
}

// A review that produced a verdict counts against its profile for the rest of the run.
export function noteReview(root, profile) {
  updateRun(root, (run) => { run.review_counts = { ...(run.review_counts ?? {}), [profile]: (run.review_counts?.[profile] ?? 0) + 1 }; });
}

// A profile that timed out is skipped until the run closes.
export function noteReviewerTimeout(root, profile) {
  updateRun(root, (run) => { run.skipped_reviewers = { ...(run.skipped_reviewers ?? {}), [profile]: SKIPPED_AFTER_TIMEOUT }; });
}

// The open run as reviewers see it, read without the lock: a missing or unreadable state means no run.
export function openRunQuietly(root) {
  try { return currentRun(readState(root)); } catch { return null; }
}
