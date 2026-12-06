import { readFileSync } from 'node:fs';
import { clip, run } from '../core/cli.mjs';
import { evidenceValid } from '../core/evidence.mjs';
import { candidateTree } from '../core/git.mjs';
import { pathsFor, readJson } from '../core/paths.mjs';
import { proofVerdict, requiredReviewTypes } from '../gates.mjs';
import { localPath } from '../safety.mjs';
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

const SEVERITY_RANK = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3, INFO: 4 };
const BLOCKING = new Set(['HIGH', 'CRITICAL']);
const severityOf = (finding) => String(finding?.severity ?? 'INFO').toUpperCase();

// Counts one failed review round per phase, type and candidate. Recording the same failed candidate
// again (review run, then wave review) never counts twice. Passing reviews leave the count alone.
// `failed` restarts after a human resume; `total` and the log keep the whole history.
// Each log entry keeps what the best attempt needs (P-018): the number of blocking findings, the blocking ones
// first among the kept findings, and the stored validation of the reviewed candidate. Entries written before
// have none of these; they are read with defaults.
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
  const ranked = [...(findings ?? [])].sort((left, right) => (SEVERITY_RANK[severityOf(left)] ?? 5) - (SEVERITY_RANK[severityOf(right)] ?? 5));
  const validation = phase.validation?.candidate === candidate && phase.validation.status === 'pass' && phase.validation.evidence ? phase.validation.evidence : null;
  record.log.push({
    round: record.total,
    candidate,
    at,
    summary: clip(summary, 300),
    findings: ranked.slice(0, 10).map((finding) => ({ severity: severityOf(finding), title: clip(finding.title, 160), ...(finding.location ? { location: clip(finding.location, 120) } : {}) })),
    blocking: ranked.filter((finding) => BLOCKING.has(severityOf(finding))).length,
    ...(validation ? { validation: { path: validation.path, hash: validation.hash } } : {}),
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
  return `${failedRounds(phase, type)} ${type} review rounds failed for phase ${phase.id} (limit ${limits.maxFailedRounds}); another round is refused. `
    + `When the run contract keeps the best attempt (on_review_limit: best-attempt), riff next names riff wave complete ${phase.id} --best-attempt, unless a CRITICAL or security HIGH finding remains. Otherwise hand the conflict to the human instead of looping:\n`
    + `1. Record each remaining finding that is not worth another round as a known residual risk: riff wave risk ${phase.id} --kind crash-window|runtime-unverified|edge-case --severity LOW|MEDIUM|HIGH --summary "..." --note "why it stays open".\n`
    + `2. Park with a conflict summary naming the competing contracts: riff wave park ${phase.id} --kind validation-failure --reason "<which contracts conflict and the options>".\n`
    + `3. Only the owner resumes it: riff wave resume ${phase.id} --reason "<decision>" records the decision and allows one more round.\n`
    + `Failed rounds so far:\n${roundLog(root, phase, candidateTree(root))}`;
}

// ---------- Best attempt (P-018, DEC-004, DEC-018) ----------

const insideOwned = (file, entry) => {
  const owned = String(entry).replace(/\\/g, '/').replace(/^(\.\/+)+/, '').replace(/\/+$/, '');
  return owned === '' || owned === '.' || file === owned || file.startsWith(`${owned}/`);
};

// The candidates of the failed rounds of `types`, best first: the fewest blocking findings, then the latest round.
// Each is `{ candidate, at, rounds: [{ type, round }], blocking, findings, validation }`, where `findings` are the
// blocking findings kept in the log, with their review type, and `validation` the stored validation a round kept.
// With several types at their limit, only a candidate that each of them reviewed is kept: a type is never waived
// for a tree it didn't read.
export function attemptCandidates(phase, types) {
  const byTree = new Map();
  for (const type of types) {
    for (const entry of phase.reviewRounds?.[type]?.log ?? []) {
      const item = byTree.get(entry.candidate) ?? { candidate: entry.candidate, at: '', rounds: [], blocking: 0, findings: [], validation: null };
      const blocking = (entry.findings ?? []).filter((finding) => BLOCKING.has(severityOf(finding)));
      item.rounds.push({ type, round: entry.round });
      item.findings.push(...blocking.map((finding) => ({ type, severity: severityOf(finding), title: finding.title, ...(finding.location ? { location: finding.location } : {}) })));
      item.blocking += Number.isInteger(entry.blocking) ? entry.blocking : blocking.length;
      if (String(entry.at ?? '') > item.at) item.at = String(entry.at ?? '');
      item.validation ??= entry.validation ?? null;
      byTree.set(entry.candidate, item);
    }
  }
  return [...byTree.values()].filter((item) => types.every((type) => item.rounds.some((round) => round.type === type)))
    .sort((left, right) => left.blocking - right.blocking || right.at.localeCompare(left.at));
}

// The validation recorded for a candidate: the phase's own when it is for that tree, else the stored copy a round
// kept, read back only when its hash still matches.
function validationRecord(root, phase, item) {
  if (phase.validation?.candidate === item.candidate) return phase.validation;
  if (!item.validation || !evidenceValid(root, item.validation)) return null;
  try { return { ...JSON.parse(readFileSync(localPath(root, item.validation.path), 'utf8')), evidence: item.validation }; }
  catch { return null; }
}

/**
 * What accepting the best attempt of an active phase would do, or why it can't. The pilot reads it to choose
 * between `accept-best-attempt` and `set-aside`, and `riff wave complete --best-attempt` carries it out, so both
 * decide the same way.
 *
 * In: the staged tree, the tracked files with unstaged changes and the round limit. Reads the state, the stored
 * evidence and Git; writes nothing.
 *
 * Out: null when no required review type is at its round limit without a proof for the staged tree. Otherwise
 * `{ types, best, validation, restore, problem }`: the review types at their limit, the chosen candidate (from
 * `attemptCandidates`, among those whose validation is known), its validation record, the files that differ
 * between the staged tree and the candidate, and `problem`: null, or `{ kind, reason }` with kind 'refused' (the
 * phase is set aside) or 'unstaged' (files to restore have unstaged changes the agent stages or discards first).
 */
export function bestAttemptPlan(root, state, phase, { staged, unstaged = [], maxFailedRounds }) {
  const required = requiredReviewTypes(root, phase, staged);
  const types = required.filter((type) => failedRounds(phase, type) >= maxFailedRounds && !proofVerdict(root, state, { kind: type, phase, tree: staged }).valid);
  if (!types.length) return null;
  const plan = { types, best: null, validation: null, restore: [], problem: null };
  const refuse = (reason) => ({ ...plan, problem: { kind: 'refused', reason } });
  const candidates = attemptCandidates(phase, types);
  if (!candidates.length && types.length > 1) return refuse(`no candidate was reviewed by every type at its round limit (${types.join(' and ')}), so none can be accepted`);
  const known = candidates.map((item) => ({ item, validation: validationRecord(root, phase, item) })).find((entry) => entry.validation);
  if (!known) return refuse('no failed round kept the validation of its candidate, so no attempt can be restored');
  Object.assign(plan, { best: known.item, validation: known.validation });
  const { best } = plan;
  // DEC-018: a known serious defect never goes through without a human.
  const serious = best.findings.filter((finding) => finding.severity === 'CRITICAL' || (finding.type === 'security' && finding.severity === 'HIGH'));
  if (serious.length) return refuse(`the best attempt keeps ${serious.map((finding) => `${finding.type} ${finding.severity} "${finding.title}"`).join(', ')}, which is never accepted as best attempt`);
  const restored = { ...phase, validation: known.validation };
  const validation = proofVerdict(root, state, { kind: 'validation', phase: restored, tree: best.candidate });
  if (!validation.valid) return refuse(`the validation of the best attempt doesn't hold: ${validation.reason}`);
  const unproven = required.filter((type) => !types.includes(type) && !proofVerdict(root, state, { kind: type, phase: restored, tree: best.candidate }).valid);
  if (unproven.length) return refuse(`the best attempt has no passing ${unproven.join(' and ')} review, and that type isn't at its round limit`);
  const paths = phase.owns?.length ? phase.owns : known.validation.allowedPaths ?? [];
  let files;
  try { files = run('git', ['diff', '--name-only', '--no-renames', '-z', staged, best.candidate], { cwd: root }).split('\0').filter(Boolean); }
  catch { return refuse('Git can no longer read the tree of the best attempt'); }
  const outside = files.filter((file) => !paths.some((entry) => insideOwned(file, entry)));
  if (!paths.length) return refuse('the phase declares no paths, so the best attempt can\'t be restored without touching other files');
  if (outside.length) return refuse(`restoring the best attempt would change files outside the phase's paths (${outside.slice(0, 10).join(', ')})`);
  plan.restore = files;
  const pending = files.filter((file) => unstaged.includes(file));
  if (pending.length) return { ...plan, problem: { kind: 'unstaged', reason: `restoring the best attempt would overwrite unstaged changes in ${pending.slice(0, 10).join(', ')}: stage them or restore them first` } };
  return plan;
}
