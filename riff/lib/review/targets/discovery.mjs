import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { now, run } from '../../core/cli.mjs';
import { evidenceValid } from '../../core/evidence.mjs';
import { event } from '../../core/events.mjs';
import { withLockRetry } from '../../core/lock.mjs';
import { pathsFor, readJson, stateDirFor } from '../../core/paths.mjs';
import { readState, saveState, TERMINAL_PHASE_STATES } from '../../core/state.mjs';
import { DISCOVERY_MANIFEST, discoverySnapshot } from '../../delivery-contract.mjs';
import { readRoadmap } from '../../roadmap.mjs';
import { localPath } from '../../safety.mjs';
import { reviewDiff } from '../prompt.mjs';
import { DISCOVERY_ROUND_LIMIT } from '../rounds.mjs';

// New dossier files not yet committed are invisible to git diff; name them so the reviewer reads them.
function untrackedDossier(root, files) {
  const untracked = run('git', ['ls-files', '--others', '--exclude-standard', '--', ...files], { cwd: root });
  return untracked ? `\n\nNew dossier files not in the diff (read them in full):\n${untracked.split('\n').map((file) => `- ${file}`).join('\n')}` : '';
}

// Failed dossier rounds since the last pass: the reviewer sees what was already raised, so later rounds
// confirm fixes and catch real contradictions instead of finding one more edge case each time.
function discoveryRoundsContext(root, state, digest, since) {
  const dir = localPath(root, `${stateDirFor(root)}/reviews`);
  if (!existsSync(dir)) return '';
  // Only rounds of this evolution: after the last pass, or after the commit the scoped review starts from.
  const sinceAt = since ? new Date(run('git', ['log', '-1', '--format=%cI', since], { cwd: root })).toISOString() : '';
  const after = [state.discovery.lastPassAt ?? '', sinceAt].sort().at(-1);
  if (!after) return '';
  const rounds = readdirSync(dir).filter((name) => name.startsWith('discovery-') && name.endsWith('.json'))
    .map((name) => readJson(path.join(dir, name), false)).filter((artifact) => artifact?.status === 'fail' && artifact.candidate !== digest && String(artifact.runAt ?? '') > after)
    .sort((left, right) => String(left.runAt).localeCompare(String(right.runAt)))
    .slice(-5);
  if (!rounds.length) return '';
  const list = rounds.map((artifact, index) => `Round ${index + 1} (${artifact.runAt}):\n${artifact.findings.map((finding) => `- ${finding.severity}: ${finding.title}`).join('\n')}`).join('\n\n');
  return `\n\nEarlier failed rounds on this evolution (the dossier was revised after each):\n\n${list}\n\nConvergence rules for this round:\n- Don't report again a finding above that the dossier now addresses; check the fix instead.\n- HIGH only for a contradiction between documents or a missing decision that forces an implementer to guess on the main path, data loss or a security exposure, including one a fix above introduced.\n- A further rare case of the same kind as above (a narrower race, a multi-step failure sequence, an operator mistake) is MEDIUM at most; recommend recording it as an operating instruction for the team.`;
}

// Record the dossier as it stands, under the lock, the way `riff discovery snapshot` does: an unchanged
// digest keeps its review, the failed rounds and the last pass carry over. The review itself runs without the lock.
function takeSnapshot(root, state) {
  const snapshot = discoverySnapshot(root);
  if (state.discovery?.digest === snapshot.digest && state.discovery.manifest === DISCOVERY_MANIFEST) return snapshot;
  withLockRetry(root, () => {
    const current = readState(root);
    const prior = current.discovery;
    const same = prior?.digest === snapshot.digest;
    current.discovery = {
      ...snapshot,
      snapshotAt: same ? prior.snapshotAt : now(),
      review: same ? prior.review ?? null : null,
      ...(same && prior.lastReviewAttempt ? { lastReviewAttempt: prior.lastReviewAttempt } : {}),
      ...(prior?.failedRounds ? { failedRounds: prior.failedRounds } : {}),
      ...(prior?.lastPassCommit ? { lastPassCommit: prior.lastPassCommit, lastPassAt: prior.lastPassAt } : {}),
    };
    saveState(root, current);
    event(root, 'discovery_snapshot', snapshot);
    state.discovery = current.discovery;
  });
  return snapshot;
}

// The phases that are ready next, by the rule of phase selection (`phase-selection.mjs`): a ready phase whose
// dependencies are all completed or skipped, plus the phases being built. Statuses come from the state; a
// phase the roadmap adds before the next sync uses its roadmap status. Null when the roadmap can't be read.
function phasesReadyNext(root, state) {
  let planned;
  try { planned = readRoadmap(root).phases; } catch { return null; }
  const recorded = new Map(state.phases.map((phase) => [phase.id, phase.status]));
  const phases = planned.map((phase) => ({ ...phase, status: recorded.get(phase.id) ?? phase.status }));
  const done = new Set([...state.phases, ...phases].filter((phase) => TERMINAL_PHASE_STATES.has(phase.status)).map((phase) => phase.id));
  return { ids: phases.map((phase) => phase.id), ready: phases.filter((phase) => phase.status === 'active' || (phase.status === 'ready' && phase.depends_on.every((id) => done.has(id)))) };
}

// The phase a finding names in its title prefix (`[P-009] ...`), or null for `[dossier]`, no prefix or an
// unknown phase: a finding RIFF can't place is judged as concerning the dossier as a whole.
function findingPhase(title, ids) {
  const marker = String(title ?? '').match(/^\s*\[([^\]]+)\]/)?.[1]?.trim();
  if (!marker) return null;
  return ids.find((id) => id === marker) ?? ids.find((id) => id.toLowerCase() === marker.toLowerCase()) ?? null;
}

// A HIGH finding that concerns only a phase that isn't ready next is recorded as MEDIUM with its original level
// kept; it is shown again when that phase starts. Everything else keeps its level. The status follows the result.
export function adjustDossierVerdict(verdict, ids, ready) {
  const findings = verdict.findings.map((finding) => {
    const phase = findingPhase(finding.title, ids);
    if (phase && ready && !ready.has(phase) && finding.severity === 'HIGH') return { ...finding, phase, severity: 'MEDIUM', original_severity: 'HIGH' };
    return { ...finding, phase };
  });
  const blocking = findings.some((finding) => ['HIGH', 'CRITICAL'].includes(finding.severity)) || (verdict.criteria ?? []).some((entry) => entry.verdict === 'unmet');
  return { ...verdict, status: blocking ? 'fail' : 'pass', findings };
}

// The findings of the most recent recorded dossier review that concern one phase. A later recorded review that
// no longer reports them replaces them. Read from the `discovery_review` events, which outlive a new snapshot.
export function keptDossierFindings(root, phaseId) {
  return lastRecordedFindings(root).filter((finding) => finding.phase === phaseId);
}

function lastRecordedFindings(root) {
  let evidence = null;
  try {
    const lines = readFileSync(pathsFor(root).events, 'utf8').split('\n').filter(Boolean).reverse();
    for (const line of lines) {
      try { const entry = JSON.parse(line); if (entry.type === 'discovery_review' && entry.evidence) { evidence = entry.evidence; break; } } catch { /* skip a malformed line */ }
    }
  } catch { /* no events yet */ }
  if (!evidenceValid(root, evidence)) return [];
  const artifact = readJson(localPath(root, evidence.path), false);
  return artifact?.findings ?? [];
}

// A scoped review doesn't re-read untouched phases, so it would silently drop their kept findings: list them,
// at their original level, for the reviewer to confirm or drop. A full review re-reads everything.
function keptFindingsContext(root) {
  const kept = lastRecordedFindings(root).filter((finding) => finding.phase);
  if (!kept.length) return '';
  const list = kept.map((finding) => `- ${finding.original_severity ?? finding.severity}: ${finding.title}`).join('\n');
  return `\n\nKept findings of the last recorded dossier review (confirm or drop each one, even in parts the change doesn't touch: report a confirmed one again with its phase marker and real level, leave out one the dossier now settles):\n${list}`;
}

// The dossier as a whole, or the change since the last accepted dossier for an evolution.
export function discoveryTarget(root, state, options) {
  const snapshot = takeSnapshot(root, state);
  if (state.discovery.review?.status === 'fail' && state.discovery.review.candidate === snapshot.digest) throw new Error('the last dossier review failed on this unchanged dossier; revise it before another round');
  if ((state.discovery.failedRounds ?? 0) >= DISCOVERY_ROUND_LIMIT) throw new Error(`${DISCOVERY_ROUND_LIMIT} dossier review rounds failed; record the unresolved findings as a blocker instead of another round`);
  // An evolution is judged as a change: the diff since the last accepted dossier, not the whole dossier again.
  const since = options.since ?? state.discovery.lastPassCommit ?? null;
  const kept = since ? keptFindingsContext(root) : '';
  const scope = since
    ? `Scoped review of an evolution. Judge the change below and its effect on the existing behavior it touches. Read unchanged dossier files only to check consistency with this change; don't re-review parts the change doesn't touch${kept ? ', except the kept findings listed below' : ''}.\n\nDossier change since ${since}:\n\n${reviewDiff(root, ['diff', since, '--', ...snapshot.files])}${untrackedDossier(root, snapshot.files)}\n\nOther dossier files (for consistency checks):\n${snapshot.files.map((file) => `- ${file}`).join('\n')}${kept}`
    : `Dossier files (read all of them):\n${snapshot.files.map((file) => `- ${file}`).join('\n')}`;
  const readiness = phasesReadyNext(root, state);
  const ready = readiness ? new Set(readiness.ready.map((phase) => phase.id)) : null;
  const phases = !readiness ? '\n\nThe roadmap phases could not be read; every finding keeps its level.'
    : `\n\nPhases ready next (a HIGH finding blocks the dossier only when it concerns one of these or the dossier as a whole):\n${readiness.ready.length ? readiness.ready.map((phase) => `- ${phase.id} ${phase.title}`).join('\n') : '- none'}`;
  return {
    candidate: snapshot.digest,
    context: `${scope}${phases}${discoveryRoundsContext(root, state, snapshot.digest, since)}`,
    adjustVerdict: (verdict) => adjustDossierVerdict(verdict, readiness?.ids ?? [], ready),
  };
}
