import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { run } from '../../core/cli.mjs';
import { readJson, stateDirFor } from '../../core/paths.mjs';
import { discoverySnapshot } from '../../delivery-contract.mjs';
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

// The dossier as a whole, or the change since the last accepted dossier for an evolution.
export function discoveryTarget(root, state, options) {
  const snapshot = discoverySnapshot(root);
  if (!state.discovery || state.discovery.digest !== snapshot.digest) throw new Error('run discovery snapshot before requesting a dossier review');
  if (state.discovery.review?.status === 'fail' && state.discovery.review.candidate === snapshot.digest) throw new Error('the last dossier review failed on this unchanged dossier; revise it and snapshot again');
  if ((state.discovery.failedRounds ?? 0) >= DISCOVERY_ROUND_LIMIT) throw new Error(`${DISCOVERY_ROUND_LIMIT} dossier review rounds failed; record the unresolved findings as a blocker instead of another round`);
  // An evolution is judged as a change: the diff since the last accepted dossier, not the whole dossier again.
  const since = options.since ?? state.discovery.lastPassCommit ?? null;
  const scope = since
    ? `Scoped review of an evolution. Judge the change below and its effect on the existing behavior it touches. Read unchanged dossier files only to check consistency with this change; don't re-review parts the change doesn't touch.\n\nDossier change since ${since}:\n\n${reviewDiff(root, ['diff', since, '--', ...snapshot.files])}${untrackedDossier(root, snapshot.files)}\n\nOther dossier files (for consistency checks):\n${snapshot.files.map((file) => `- ${file}`).join('\n')}`
    : `Dossier files (read all of them):\n${snapshot.files.map((file) => `- ${file}`).join('\n')}`;
  return { candidate: snapshot.digest, context: `${scope}${discoveryRoundsContext(root, state, snapshot.digest, since)}` };
}
