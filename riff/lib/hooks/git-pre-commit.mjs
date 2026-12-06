import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { validationTimeoutSeconds } from '../core/config.mjs';
import { event } from '../core/events.mjs';
import { baseline, candidateTree } from '../core/git.mjs';
import { pathsFor } from '../core/paths.mjs';
import { activePhases, readState } from '../core/state.mjs';
import { phaseProof, stoppedWorkError } from '../gates.mjs';
import { requireLessons } from '../lessons.mjs';
import { orphanFinding, plainFinding, scanFile } from '../safety.mjs';

// Git calls this hook with no JSON payload; its exit code decides the commit.
export const raw = true;

function preCommit(root) {
  // Read paths and bytes from the index, including files removed only from the worktree.
  // NUL delimiters preserve spaces, newlines and Git's otherwise quoted filenames.
  let findings;
  try {
    const files = execFileSync('git', ['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMRT'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
    findings = files.flatMap((file) => {
      const text = execFileSync('git', ['show', `:${file}`], { cwd: root, encoding: 'utf8', maxBuffer: Infinity, stdio: ['ignore', 'pipe', 'pipe'] });
      const results = scanFile(path.join(root, file), text);
      if (/^\.env(?:\.|$)/.test(path.basename(file)) && !file.endsWith('.example')) {
        results.push({ kind: 'environment_file', severity: 'HIGH', summary: `Private environment file ${file} is staged for commit.` });
      }
      const orphan = orphanFinding(root, path.join(root, file));
      if (orphan) results.push(orphan);
      return results;
    }).map(plainFinding);
  } catch {
    process.stderr.write('RIFF pre-commit blocked: could not inspect the staged files. Resolve the Git index or read failure before committing.\n');
    return 1;
  }
  const blocking = findings.find((finding) => ['HIGH', 'CRITICAL'].includes(finding.severity));
  if (blocking) {
    process.stderr.write(`RIFF pre-commit blocked: ${blocking.summary}\nWhat could happen: ${blocking.what_could_happen}\nAffected: ${blocking.affected}\nRecommended fix: ${blocking.recommended_fix}\nWhy RIFF stops: ${blocking.decision_reason}\n`);
    return 1;
  }
  for (const finding of findings) {
    process.stderr.write(`RIFF pre-commit warning: ${finding.summary}\nRecommended check: ${finding.recommended_fix}\nWhy RIFF continues: ${finding.decision_reason}\n`);
    // A linked worktree without its own state must not gain a stray state folder.
    if (existsSync(pathsFor(root).riff)) event(root, 'git_pre_commit_warning', { hook: finding.kind, severity: finding.severity, summary: finding.summary });
  }
  try { requireLessons(root, baseline(root), candidateTree(root), { run: true, timeoutSeconds: validationTimeoutSeconds(root, {}) }); }
  catch (error) { process.stderr.write(`RIFF pre-commit blocked: ${error.message}\n`); return 1; }
  let state;
  try { state = readState(root); } catch { return 0; }
  // A batch commits every active phase at once, so each needs its own evidence for this staged tree.
  const actives = activePhases(state);
  if (!actives.length) return 0;
  const candidate = candidateTree(root);
  // Work of a phase set aside never rides along with the commit of the phases still active.
  const stopped = stoppedWorkError(root, state, candidate);
  if (stopped) {
    process.stderr.write(`RIFF pre-commit blocked: ${stopped}\n`);
    return 1;
  }
  const planning = {};
  const bestAttempt = [];
  const reviewPending = {};
  for (const active of actives) {
    const label = actives.length > 1 ? ` (phase ${active.id})` : '';
    // A staged tree that differs from the validated and reviewed tree only in planning documents keeps that evidence.
    const { tree, files, failure, pending } = phaseProof(root, state, active, candidate);
    if (files.length) planning[active.id] = files;
    // A review running in the background (P-022) doesn't hold the commit; the event names it, and finish refuses
    // the delivery until its verdict is recorded.
    if (pending.length) reviewPending[active.id] = pending;
    // A phase accepted as best attempt (P-018) passes on the tree it accepted, through the waiver phaseProof reads;
    // the event names it, so a commit let through with open findings shows in the log.
    if (!failure && active.acceptance?.source === 'best-attempt' && active.acceptance.tree === tree) bestAttempt.push(active.id);
    if (failure) {
      const reason = failure.kind === 'validation' ? failure.reason
        : failure.kind === 'security' ? 'this sensitive wave needs a fresh passing security receipt for this exact staged tree.'
          : `the active wave needs a fresh passing ${failure.kind} review receipt for this exact staged tree.`;
      process.stderr.write(`RIFF pre-commit blocked${label}: ${reason}\n`);
      return 1;
    }
  }
  event(root, 'git_pre_commit', { phase: actives.map((phase) => phase.id).join(','), candidate, ...(Object.keys(planning).length ? { planningOnly: planning } : {}), ...(bestAttempt.length ? { acceptedBestAttempt: bestAttempt } : {}), ...(Object.keys(reviewPending).length ? { reviewPending } : {}) });
  return 0;
}

export function main(root) {
  process.exitCode = preCommit(root);
}
