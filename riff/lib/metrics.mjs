import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathsFor } from './core/paths.mjs';

// Run figures read from a project's event log and review artifacts (docs/metrics.md, data contract D-009).
// Reading only: nothing here takes the lock, writes a file or records an event. A figure the log can't
// give is null, never 0. Event names this module doesn't know are ignored, so later phases can add events
// to the log before they add a figure for them.

// A stop that needed a human, and its cause from the `kind` the stop was recorded with.
export const STOP_EVENTS = new Set(['phase_parked', 'phase_blocked', 'phase_awaiting_human']);
export const STOP_CAUSES = ['human_gesture_or_permission', 'credentials_or_access', 'production_or_third_party', 'validation_or_review', 'destructive_target', 'other'];
const CAUSE_OF_KIND = {
  'human-gesture': 'human_gesture_or_permission',
  permission: 'human_gesture_or_permission',
  'human-gesture-or-permission': 'human_gesture_or_permission',
  'credentials-or-access': 'credentials_or_access',
  credentials: 'credentials_or_access',
  access: 'credentials_or_access',
  'third-party-verification': 'production_or_third_party',
  'production-verification': 'production_or_third_party',
  'production-or-third-party': 'production_or_third_party',
  'third-party': 'production_or_third_party',
  production: 'production_or_third_party',
  'validation-failure': 'validation_or_review',
  'review-failure': 'validation_or_review',
  'validation-or-review': 'validation_or_review',
  'destructive-target': 'destructive_target',
};

export function stopCause(kind) {
  return CAUSE_OF_KIND[String(kind ?? '').trim().toLowerCase().replaceAll('_', '-')] ?? 'other';
}

// Events written by RIFF commands that show the build moving again after a stop. Hook events are left out:
// they fire on every tool call and at each turn end, whether or not anyone answered the stop.
export const ACTIVITY_EVENTS = new Set([
  'phase_active', 'phase_checkpoint', 'phase_decision', 'phase_completed', 'phase_accepted', 'residual_risk',
  'validation', 'targeted_retry', 'regression_check', 'verification_report',
  'review_run', 'review_unavailable', 'review_timeout', 'functional_review', 'security_review',
  'run_started',
]);

const REVIEW_FAILURE_EVENTS = new Set(['review_unavailable', 'review_timeout']);
// Review records written by `riff wave review` and its siblings. A record with no matching `review_run` (same
// phase, type and candidate) that comes before the first review run of the log predates review runs being
// logged, so the run holding it can't say how many reviews ran or how long they took.
const REVIEW_RECORD = /^[a-z]+_review$/;
const DOSSIER_REVIEW_TYPES = new Set(['discovery', 'dossier']);
const FINAL_REPORT_EVENTS = new Set(['final_report']);

const reviewType = (event) => event.reviewType ?? null;
// `<via>:<model>`, without the effort suffix of the reviewer id.
const reviewerLabel = (id) => (typeof id === 'string' ? id.replace(/@[^@:]*$/, '') : null);
const time = (event) => Date.parse(event.at);

// The events of the log, in file order, each with a readable `at`. Malformed lines are skipped.
export function readEvents(root) {
  const file = pathsFor(root).events;
  if (!existsSync(file)) return { found: false, events: [] };
  const events = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let parsed;
    try { parsed = JSON.parse(line); } catch { continue; }
    if (parsed && typeof parsed.type === 'string' && Number.isFinite(time(parsed))) events.push(parsed);
  }
  return { found: true, events };
}

// A bound of --since or --until. A date alone covers the whole day, in UTC.
export function parseBound(value, end = false) {
  if (value === undefined || value === null) return null;
  const text = String(value);
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(text) ? Date.parse(`${text}T${end ? '23:59:59.999' : '00:00:00.000'}Z`) : Date.parse(text);
  if (!Number.isFinite(parsed)) throw new Error(`invalid date ${text}; use YYYY-MM-DD or an ISO time`);
  return parsed;
}

export function selectPeriod(events, { since = null, until = null } = {}) {
  return events.filter((event) => (since === null || time(event) >= since) && (until === null || time(event) <= until));
}

// Groups the selected events into runs. With `run_started` and `run_finished` events each run holds the
// events between them, and events outside any run form one more entry with no id. Without them the whole
// selected period is one run. `index` ties each event back to its run for figures that read the whole stream.
export function groupRuns(events) {
  const runEvent = (event) => (event.type === 'run_started' || event.type === 'run_finished') && typeof event.id === 'string';
  const tagged = events.map((event) => ({ event, run: null }));
  if (!events.some(runEvent)) {
    const run = { id: null, bounded_by: 'period', logHasRuns: false, ended: false, events };
    for (const entry of tagged) entry.run = run;
    return { runs: [run], stream: tagged };
  }
  const runs = [];
  const outside = { id: null, bounded_by: 'period', logHasRuns: true, ended: false, events: [] };
  const open = (id) => { const run = { id, bounded_by: 'events', logHasRuns: true, ended: false, events: [] }; runs.push(run); return run; };
  // A run that started before the selected period: its events up to its run_finished still belong to it.
  const first = events.find(runEvent);
  let current = first.type === 'run_finished' ? open(first.id) : null;
  for (const entry of tagged) {
    const { event } = entry;
    if (runEvent(event) && event.type === 'run_started') current = open(event.id);
    const run = current ?? outside;
    run.events.push(event);
    entry.run = run;
    if (runEvent(event) && event.type === 'run_finished' && current?.id === event.id) { current.ended = true; current = null; }
  }
  if (outside.events.length) runs.push(outside);
  return { runs, stream: tagged };
}

// Seconds a review took: from the `runAt` of its artifact to the `review_run` event. A timeout carries its
// limit. Anything else is unknown.
function reviewSeconds(event, context) {
  if (event.type === 'review_timeout') return Number.isFinite(Number(event.minutes)) ? Number(event.minutes) * 60 : null;
  if (event.type !== 'review_run') return null;
  const artifact = context.artifact(event.artifact);
  const started = Date.parse(artifact?.runAt);
  if (!Number.isFinite(started)) return null;
  return Math.max(0, Math.round((time(event) - started) / 1000));
}

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

// One entry per reviewer and review type. Durations stay attached, hidden from JSON, so a total can
// recompute medians. One unknown duration makes the median and the longest unknown for that entry.
export function reviewEntries(groups) {
  return [...groups.values()].sort((a, b) => String(a.reviewer ?? '￿').localeCompare(String(b.reviewer ?? '￿')) || String(a.type).localeCompare(String(b.type))).map((group) => {
    const complete = !group.durations.includes(null);
    const entry = {
      reviewer: group.reviewer, type: group.type, count: group.count,
      median_seconds: complete ? median(group.durations) : null,
      max_seconds: complete && group.durations.length ? Math.max(...group.durations) : null,
      failed: group.failed,
    };
    Object.defineProperty(entry, 'durations', { value: group.durations, enumerable: false });
    return entry;
  });
}

function addReview(groups, { reviewer, type, seconds, failed }) {
  const key = `${reviewer ?? ''}\u0000${type ?? ''}`;
  const group = groups.get(key) ?? { reviewer, type, count: 0, durations: [], failed: 0 };
  group.count += 1;
  group.durations.push(seconds);
  if (failed) group.failed += 1;
  groups.set(key, group);
}

const reviewKey = (type, event) => `${type ?? ''}\u0000${event.phase ?? ''}\u0000${event.candidate ?? ''}`;
const isReviewRun = (event) => event.type === 'review_run' || REVIEW_FAILURE_EVENTS.has(event.type);

// Tells whether a review record predates review runs being logged, from the whole log.
function unloggedReview(events) {
  const first = events.find(isReviewRun);
  const firstAt = first ? time(first) : Infinity;
  const logged = new Set(events.filter((event) => event.type === 'review_run').map((event) => reviewKey(reviewType(event), event)));
  return (event) => time(event) < firstAt && !logged.has(reviewKey(event.type.slice(0, -'_review'.length), event));
}

const reviewsKnown = (run, context) => !run.events.some((event) => REVIEW_RECORD.test(event.type) && context.unloggedReview(event));

// Reviews that ran in the background (P-022): a phase completed with them pending names their phase, type and tree.
function backgroundReviews(events) {
  const keys = new Set();
  const phaseTypes = new Set();
  for (const event of events) {
    if (event.type !== 'phase_completed' || !Array.isArray(event.reviewPending?.types)) continue;
    for (const type of event.reviewPending.types) {
      keys.add(reviewKey(type, { phase: event.phase, candidate: event.reviewPending.tree }));
      phaseTypes.add(`${type}\u0000${event.phase}`);
    }
  }
  return {
    // A log without background reviews keeps the figures it had before P-022: this one is left out.
    any: keys.size > 0 || events.some((event) => event.type === 'review_wait'),
    has: (event) => keys.has(reviewKey(reviewType(event), event)),
    timedOut: (event) => phaseTypes.has(`${reviewType(event)}\u0000${event.phase}`),
  };
}

// The milliseconds a review ran: from the `runAt` of its artifact to its `review_run` event; a timeout lasts its
// limit. Null when unknown.
function reviewSpan(event, context) {
  if (event.type === 'review_timeout') return Number.isFinite(Number(event.minutes)) ? [time(event) - Number(event.minutes) * 60_000, time(event)] : null;
  const started = Date.parse(context.artifact(event.artifact)?.runAt);
  return Number.isFinite(started) ? [Math.min(started, time(event)), time(event)] : null;
}

// The length of the union of [start, end] spans, so reviews run side by side count once.
function coveredMs(spans) {
  let total = 0;
  let reach = -Infinity;
  for (const [start, end] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (end <= reach) continue;
    total += end - Math.max(start, reach);
    reach = end;
  }
  return total;
}

// Each figure of a run, in the order of D-009. A figure reads the run's events, or the whole selected
// stream when it depends on what happened before (a pass, a failure) or after (the next activity).
export const FIGURES = {
  stops(run) {
    const stops = Object.fromEntries(STOP_CAUSES.map((cause) => [cause, 0]));
    for (const event of run.events) if (STOP_EVENTS.has(event.type)) stops[stopCause(event.kind)] += 1;
    return stops;
  },
  // Time from a stop to the next activity. Stops that come while already waiting don't restart the clock.
  // A stop still waiting at the end of the selected period makes the figure unknown.
  waiting_seconds(run, context) {
    let total = 0;
    let waiting = null;
    for (const { event, run: owner } of context.stream) {
      if (waiting && ACTIVITY_EVENTS.has(event.type)) {
        if (waiting.run === run) total += Math.max(0, time(event) - time(waiting.event));
        waiting = null;
      } else if (!waiting && STOP_EVENTS.has(event.type)) waiting = { event, run: owner };
    }
    if (waiting?.run === run) return null;
    return Math.round(total / 1000);
  },
  // Time the build waited on reviews. A blocking review holds the build for its whole run (reviews side by side
  // count once); one that runs in the background holds it only while `riff finish --wait-reviews` waits for it
  // (`review_wait`). An unavailable review, or one whose artifact can't be read, makes the blocking figure unknown.
  review_waiting_seconds(run, context) {
    if (!reviewsKnown(run, context)) return null;
    const spans = [];
    let unknown = false;
    for (const event of run.events) {
      if (event.type === 'review_unavailable') { unknown = true; continue; }
      if (event.type === 'review_run' ? context.background.has(event) : event.type !== 'review_timeout' || context.background.timedOut(event)) continue;
      const span = reviewSpan(event, context);
      if (span) spans.push(span);
      else unknown = true;
    }
    const waited = run.events.filter((event) => event.type === 'review_wait' && event.background === true).reduce((sum, event) => sum + (Number(event.waited_ms) || 0), 0);
    return { blocking: unknown ? null : Math.round(coveredMs(spans) / 1000), background: Math.round(waited / 1000) };
  },
  reviews(run, context) {
    if (!reviewsKnown(run, context)) return null;
    const groups = new Map();
    for (const event of run.events) {
      if (event.type === 'review_run') addReview(groups, { reviewer: reviewerLabel(event.reviewer), type: reviewType(event), seconds: reviewSeconds(event, context), failed: event.status === 'fail' });
      else if (REVIEW_FAILURE_EVENTS.has(event.type)) addReview(groups, { reviewer: null, type: reviewType(event), seconds: reviewSeconds(event, context), failed: true });
    }
    return reviewEntries(groups);
  },
  // A review of the same type and phase that runs again after one of them passed.
  reviews_repeated_after_pass(run, context) {
    if (!reviewsKnown(run, context)) return null;
    const passed = new Set();
    let repeated = 0;
    for (const { event, run: owner } of context.stream) {
      if (event.type !== 'review_run') continue;
      const key = `${reviewType(event)}\u0000${event.phase ?? ''}`;
      if (passed.has(key) && owner === run) repeated += 1;
      if (event.status === 'pass') passed.add(key);
    }
    return repeated;
  },
  dossier_reviews(run, context) {
    if (!reviewsKnown(run, context)) return null;
    return run.events.filter((event) => event.type === 'review_run' && DOSSIER_REVIEW_TYPES.has(reviewType(event))).length;
  },
  dossier_versions(run, context) {
    if (!reviewsKnown(run, context)) return null;
    return new Set(run.events.filter((event) => event.type === 'review_run' && DOSSIER_REVIEW_TYPES.has(reviewType(event))).map((event) => event.candidate)).size;
  },
  // Completed phases with no failed validation or review recorded for them earlier in the selected period.
  phases_first_time(run, context) {
    const failed = new Set();
    const firstTime = new Set();
    for (const { event, run: owner } of context.stream) {
      const phase = event.phase;
      if (!phase) continue;
      const failure = event.status === 'fail' && (event.type === 'validation' || event.type === 'review_run' || REVIEW_RECORD.test(event.type));
      if (failure) failed.add(phase);
      if (event.type === 'phase_completed' && owner === run && !failed.has(phase)) firstTime.add(phase);
    }
    return firstTime.size;
  },
  phases_completed(run) {
    return new Set(run.events.filter((event) => event.type === 'phase_completed').map((event) => event.phase)).size;
  },
  // True with a final report in the run, false for a run that finished without one, unknown otherwise.
  final_report(run) {
    if (run.events.some((event) => FINAL_REPORT_EVENTS.has(event.type))) return true;
    return run.ended ? false : null;
  },
};

// Reads a review artifact named by an event, only inside the project's state folder.
function artifactReader(root) {
  const folder = path.resolve(pathsFor(root).riff);
  const cache = new Map();
  return (relative) => {
    if (typeof relative !== 'string' || !relative) return null;
    const file = path.resolve(root, relative);
    if (!file.startsWith(`${folder}${path.sep}`)) return null;
    if (!cache.has(file)) {
      let value = null;
      try { value = JSON.parse(readFileSync(file, 'utf8')); } catch { value = null; }
      cache.set(file, value);
    }
    return cache.get(file);
  };
}

// Figures of one project. `label` is the root as the caller named it, so the output doesn't depend on
// where the project sits on the machine.
export function projectMetrics(root, { since = null, until = null, label = root } = {}) {
  const { found, events } = readEvents(root);
  if (!found) return { root: label, log_found: false, runs: [] };
  const selected = selectPeriod(events, { since, until });
  const { runs, stream } = groupRuns(selected);
  const context = { stream, artifact: artifactReader(root), unloggedReview: unloggedReview(events), background: backgroundReviews(events) };
  return {
    root: label,
    log_found: true,
    runs: runs.map((run) => {
      const entry = { id: run.id, bounded_by: run.bounded_by };
      for (const [name, figure] of Object.entries(FIGURES)) {
        if (name === 'review_waiting_seconds' && !context.background.any) continue;
        entry[name] = figure(run, context);
      }
      Object.defineProperty(entry, 'label', { value: runLabel(run), enumerable: false });
      return entry;
    }),
  };
}

function runLabel(run) {
  if (run.id) return `Run ${run.id} (bounded by run events${run.ended ? '' : ', still open'})`;
  if (run.logHasRuns) return 'Outside any run (events between runs, counted as one period)';
  return 'Whole period (no run events in the selected period: it counts as one run)';
}

const sumOrNull = (values) => (values.some((value) => value === null) ? null : values.reduce((sum, value) => sum + value, 0));

const UNKNOWN_TOTAL = { stops: null, questions: null, waiting_seconds: null, reviews: null, reviews_repeated_after_pass: null, dossier_reviews: null, dossier_versions: null, phases_first_time: null, phases_completed: null, runs_without_final_report: null };

// The sum of every run of every project. A figure unknown in one run is unknown in the total, and a
// project without an event log makes every figure of the total unknown.
export function totalMetrics(projects) {
  const runs = projects.flatMap((project) => project.runs);
  if (projects.some((project) => !project.log_found)) return { projects: projects.length, runs: runs.length, ...UNKNOWN_TOTAL };
  const stops = Object.fromEntries(STOP_CAUSES.map((cause) => [cause, runs.reduce((sum, run) => sum + run.stops[cause], 0)]));
  let reviews = null;
  if (!runs.some((run) => run.reviews === null)) {
    const groups = new Map();
    for (const entry of runs.flatMap((run) => run.reviews)) {
      const key = `${entry.reviewer ?? ''}\u0000${entry.type ?? ''}`;
      const group = groups.get(key) ?? { reviewer: entry.reviewer, type: entry.type, count: 0, durations: [], failed: 0 };
      group.count += entry.count;
      group.durations.push(...entry.durations);
      group.failed += entry.failed;
      groups.set(key, group);
    }
    reviews = reviewEntries(groups);
  }
  const withoutReport = runs.filter((run) => run.final_report !== true);
  return {
    projects: projects.length,
    runs: runs.length,
    stops,
    questions: Object.values(stops).reduce((sum, value) => sum + value, 0),
    waiting_seconds: sumOrNull(runs.map((run) => run.waiting_seconds)),
    ...(runs.some((run) => 'review_waiting_seconds' in run) ? { review_waiting_seconds: runs.some((run) => !run.review_waiting_seconds) ? null : {
      blocking: sumOrNull(runs.map((run) => run.review_waiting_seconds.blocking)),
      background: sumOrNull(runs.map((run) => run.review_waiting_seconds.background)),
    } } : {}),
    reviews,
    reviews_repeated_after_pass: sumOrNull(runs.map((run) => run.reviews_repeated_after_pass)),
    dossier_reviews: sumOrNull(runs.map((run) => run.dossier_reviews)),
    dossier_versions: sumOrNull(runs.map((run) => run.dossier_versions)),
    phases_first_time: sumOrNull(runs.map((run) => run.phases_first_time)),
    phases_completed: sumOrNull(runs.map((run) => run.phases_completed)),
    runs_without_final_report: withoutReport.some((run) => run.final_report === null) ? null : withoutReport.length,
  };
}

export function collectMetrics(projects, { since = null, until = null } = {}) {
  const measured = projects.map(({ root, label }) => projectMetrics(root, { since, until, label }));
  return { projects: measured, total: totalMetrics(measured) };
}

// Text output.

const CAUSE_LABELS = {
  human_gesture_or_permission: 'human gesture or permission',
  credentials_or_access: 'missing credentials or access',
  production_or_third_party: 'production or third-party check',
  validation_or_review: 'failed validation or review',
  destructive_target: 'destructive target not identified',
  other: 'other',
};

export function formatSeconds(seconds) {
  if (seconds === null || seconds === undefined) return 'unknown';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return [hours ? `${hours}h` : '', hours || minutes ? `${minutes}m` : '', `${rest}s`].filter(Boolean).join(' ');
}

const known = (value) => (value === null || value === undefined ? 'unknown' : String(value));

function figureLines(figures, indent) {
  const lines = [];
  if (figures.stops === null) lines.push('Stops that needed a human: unknown');
  else {
    lines.push(`Stops that needed a human: ${Object.values(figures.stops).reduce((sum, value) => sum + value, 0)}`);
    for (const cause of STOP_CAUSES) lines.push(`  ${CAUSE_LABELS[cause]}: ${figures.stops[cause]}`);
  }
  lines.push(`Waiting time after stops: ${formatSeconds(figures.waiting_seconds)}`);
  const onReviews = figures.review_waiting_seconds;
  if (onReviews !== undefined) lines.push(`Waiting on reviews: ${onReviews ? `blocking ${formatSeconds(onReviews.blocking)}, background ${formatSeconds(onReviews.background)}` : 'unknown'}`);
  if (figures.reviews === null) lines.push('Reviews: unknown');
  else if (!figures.reviews.length) lines.push('Reviews: none');
  else {
    lines.push('Reviews (reviewer, type: count, median, longest, failed):');
    for (const entry of figures.reviews) lines.push(`  ${entry.reviewer ?? 'unknown reviewer'}, ${entry.type ?? 'unknown type'}: ${entry.count}, median ${formatSeconds(entry.median_seconds)}, longest ${formatSeconds(entry.max_seconds)}, failed ${entry.failed}`);
  }
  lines.push(`Reviews repeated after a pass: ${known(figures.reviews_repeated_after_pass)}`);
  lines.push(`Dossier reviews: ${known(figures.dossier_reviews)} for ${known(figures.dossier_versions)} dossier versions`);
  lines.push(`Phases completed: ${known(figures.phases_completed)}, without a failed validation or review: ${known(figures.phases_first_time)}`);
  return lines.map((line) => `${indent}${line}`);
}

export function formatText(result, { since = null, until = null } = {}) {
  const period = since || until ? `Period: ${since ? `from ${since}` : 'from the start of the log'} ${until ? `to ${until}` : 'to the end of the log'}` : 'Period: the whole log';
  const lines = [period, ''];
  for (const project of result.projects) {
    lines.push(`Project ${project.root}`);
    if (!project.log_found) lines.push('  No event log.');
    for (const run of project.runs) {
      lines.push(`  ${run.label}`);
      lines.push(...figureLines(run, '    '));
      lines.push(`    Final report: ${run.final_report === null ? 'unknown' : run.final_report ? 'yes' : 'no'}`);
    }
    lines.push('');
  }
  if (result.projects.length > 1) {
    const total = result.total;
    lines.push(`Total (${total.projects} projects, ${total.runs} runs)`);
    lines.push(...figureLines(total, '  '));
    lines.push(`  Runs without a final report: ${known(total.runs_without_final_report)}`);
    lines.push('');
  }
  return lines.join('\n');
}
