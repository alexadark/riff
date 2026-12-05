import { clip, run } from '../core/cli.mjs';
import { candidateTree } from '../core/git.mjs';
import { pathsFor, readJson } from '../core/paths.mjs';
import { reviewerConfig } from './chain.mjs';
import { reviewDiff } from './prompt.mjs';

export const DISCOVERY_ROUND_LIMIT = 2;

export const ROUND_LOG_LIMIT = 12;

const DEFAULT_DELTA_MAX_LINES = 400;

// Reviewer settings plus `reviewers.deltaMaxLines`: the largest diff, in changed lines, that a delta review covers.
export function reviewLimits(root) {
  const config = readJson(pathsFor(root).config, false) ?? {};
  const deltaMaxLines = config.reviewers?.deltaMaxLines;
  return { ...reviewerConfig(config), deltaMaxLines: Number.isInteger(deltaMaxLines) && deltaMaxLines >= 0 ? deltaMaxLines : DEFAULT_DELTA_MAX_LINES };
}

// The tree a delta review compares against: the last recorded passing review of this phase and type, when
// it is intact, bound to another tree, and no failed round ran after it. A failed round keeps the full
// re-review with its recheck rules and counts.
export function deltaBase(phase, type, candidate, receipt, artifact) {
  if (receipt?.status !== 'pass' || !receipt.candidate || receipt.candidate === candidate || artifact?.candidate !== receipt.candidate) return null;
  const passedAt = String(artifact.runAt ?? receipt.reviewedAt ?? '');
  const failedSince = (phase.reviewRounds?.[type]?.log ?? []).some((entry) => String(entry.at) >= passedAt);
  return failedSince ? null : receipt.candidate;
}

// Lines added plus lines removed between two trees, limited to `pathspec`; null for a binary change or a Git error.
export function changedLines(root, from, to, pathspec = []) {
  try {
    const rows = run('git', ['diff', '--numstat', '--no-renames', from, to, ...(pathspec.length ? ['--', ...pathspec] : [])], { cwd: root }).split('\n').filter(Boolean);
    let total = 0;
    for (const [added, removed] of rows.map((row) => row.split('\t'))) {
      if (added === '-' || removed === '-') return null;
      total += Number(added) + Number(removed);
    }
    return total;
  } catch { return null; }
}

export function failedRounds(phase, type) {
  return Number(phase.reviewRounds?.[type]?.failed ?? 0);
}

// Counts one failed review round per phase, type and candidate. Recording the same failed candidate
// again (review run, then wave review) never counts twice. Passing reviews leave the count alone.
// `failed` restarts after a human resume; `total` and the log keep the whole history.
export function noteReviewRound(phase, type, { candidate, status, summary, findings, at }) {
  if (!['functional', 'security'].includes(type) || status !== 'fail') return false;
  phase.reviewRounds ??= {};
  const record = phase.reviewRounds[type] ??= { failed: 0, total: 0, log: [] };
  record.failed = Number(record.failed ?? 0);
  record.total = Number(record.total ?? record.failed);
  record.log ??= [];
  if (record.log.some((entry) => entry.candidate === candidate && entry.round > Number(record.resetAtRound ?? 0))) return false;
  record.failed += 1;
  record.total += 1;
  record.log.push({
    round: record.total,
    candidate,
    at,
    summary: clip(summary, 300),
    findings: (findings ?? []).slice(0, 10).map((finding) => ({ severity: String(finding.severity ?? 'INFO').toUpperCase(), title: clip(finding.title, 160), ...(finding.location ? { location: clip(finding.location, 120) } : {}) })),
  });
  record.log = record.log.slice(-ROUND_LOG_LIMIT);
  return true;
}

export function changedBetween(root, from, to) {
  try {
    const files = run('git', ['diff', '--name-only', from, to], { cwd: root }).split('\n').filter(Boolean);
    return files.length ? `${files.slice(0, 8).join(', ')}${files.length > 8 ? ` (+${files.length - 8} more)` : ''}` : 'no file change';
  } catch { return 'unknown (tree no longer available)'; }
}

// Compact history of every failed round of the phase, all review types together, so a reviewer
// sees which fixes earlier rounds asked for and can detect oscillation between contracts.
export function roundLog(root, phase, candidate) {
  const entries = ['functional', 'security'].flatMap((type) => (phase.reviewRounds?.[type]?.log ?? []).map((entry) => ({ ...entry, type })))
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return entries.map((entry, index) => {
    const next = entries[index + 1]?.candidate ?? candidate;
    const findings = (entry.findings ?? []).map((finding) => `\n  - ${finding.severity}: ${finding.title}${finding.location ? ` (${finding.location})` : ''}`).join('');
    return `- ${entry.type} round ${entry.round} on ${String(entry.candidate).slice(0, 12)} (${String(entry.at).slice(0, 16)}): ${entry.summary}${findings}\n  Changed after this round: ${next === entry.candidate ? 'nothing yet' : changedBetween(root, entry.candidate, next)}`;
  }).join('\n');
}

// From the second round the reviewer re-checks: earlier findings and the change made since the last
// failed round, not a fresh review from scratch that would surface a new set of edge cases each time.
export function convergenceContext(root, phase, type, candidate, limits) {
  const failed = failedRounds(phase, type);
  if (failed + 1 < limits.convergenceFromRound) return '';
  const last = (phase.reviewRounds?.[type]?.log ?? []).at(-1);
  const sinceLast = last && last.candidate !== candidate ? `\n\nChange since the last failed ${type} round (${String(last.candidate).slice(0, 12)}):\n\n${reviewDiff(root, ['diff', last.candidate, candidate])}` : '';
  return `\n\nRe-review: this is ${type} review round ${failed + 1} for this phase; after ${limits.maxFailedRounds} failed rounds the phase goes to a human. Earlier failed rounds, oldest first, with the files changed in response:\n${roundLog(root, phase, candidate)}${sinceLast}\n\nRules for this round:\n- Check that each earlier HIGH or CRITICAL finding is fixed. Report one again only if it is still there.\n- Read the change since the last round. A new HIGH or CRITICAL finding is allowed only when that change introduced it, or when a done_when criterion is plainly not met in normal use.\n- Any other new problem is MEDIUM at most, even if you would have rated it higher in a first review.\n- If a finding reverses a fix made for an earlier finding, or conflicts with a done_when criterion, a security requirement or a recorded decision, start its title with "CONFLICT:", name both contracts and the earlier round, and rate it MEDIUM so the human can choose.`;
}

export function roundCapMessage(root, phase, type, limits) {
  return `${failedRounds(phase, type)} ${type} review rounds failed for phase ${phase.id} (limit ${limits.maxFailedRounds}); another round is refused. Hand the conflict to the human instead of looping:\n`
    + `1. Record each remaining finding that is not worth another round as a known residual risk: riff wave risk ${phase.id} --kind crash-window|runtime-unverified|edge-case --severity LOW|MEDIUM|HIGH --summary "..." --note "why it stays open".\n`
    + `2. Park with a conflict summary naming the competing contracts: riff wave park ${phase.id} --kind validation-failure --reason "<which contracts conflict and the options>".\n`
    + `3. Only the owner resumes it: riff wave resume ${phase.id} --reason "<decision>" records the decision and allows one more round.\n`
    + `Failed rounds so far:\n${roundLog(root, phase, candidateTree(root))}`;
}
