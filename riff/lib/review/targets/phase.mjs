import { readFileSync } from 'node:fs';
import path from 'node:path';
import { clip, stripAnsi } from '../../core/cli.mjs';
import { receiptFor } from '../../core/evidence.mjs';
import { baseline } from '../../core/git.mjs';
import { stateDirFor } from '../../core/paths.mjs';
import { activePhase, phaseById } from '../../core/state.mjs';
import { observationList } from '../../dashboard.mjs';
import { requireValidation, storedReviewValid } from '../../gates.mjs';
import { describeResult } from '../../guardrails.mjs';
import { localPath } from '../../safety.mjs';
import { expectCriteria } from '../output.mjs';
import { reviewDiff, reviewPhaseContext } from '../prompt.mjs';
import { changedLines, convergenceContext, deltaBase, failedRounds, reviewLimits, roundCapMessage } from '../rounds.mjs';

function decisionsContext(phase) {
  if (!phase.decisions?.length) return '';
  return `\n\nDecisions recorded during this phase (they explain intentional tradeoffs and criterion interpretations; judge whether each is justified instead of reversing it silently):\n${phase.decisions.map((decision) => `- ${String(decision.at).slice(0, 10)}${decision.type ? ` [${decision.type}]` : ''}${decision.source !== 'agent' ? ` (${decision.source})` : ''}: ${decision.note}`).join('\n')}`;
}

function readJsonQuietly(root, relative) {
  try { return JSON.parse(readFileSync(localPath(root, relative), 'utf8')); } catch { return null; }
}

// Verification steps observed for this candidate: the manifest attached at validation, the steps of the
// report RIFF wrote at that validation, or a manifest at the conventional or `verify`-declared path.
function verificationSteps(root, phase, validation) {
  const attached = validation.verificationManifest?.path;
  const reportRun = validation.verification?.path ? path.join(path.dirname(validation.verification.path), 'run.json') : null;
  const candidates = [
    attached && { file: attached, attested: true },
    reportRun && { file: reportRun, attested: true, report: true },
    { file: `${stateDirFor(root)}/verification/${phase.id}/manifest.json`, attested: false },
    ...(phase.verify ?? []).flatMap((item) => [...String(item).matchAll(/[\w./-]+\.json\b/g)].map((match) => ({ file: match[0], attested: false }))),
  ].filter(Boolean);
  for (const source of candidates) {
    const data = readJsonQuietly(root, source.file);
    const steps = (data?.steps ?? []).filter((step) => step && step.name && step.name !== 'Automated checks');
    if (!steps.length) continue;
    const matches = data.candidate === validation.candidate;
    return { ...source, steps, matches, candidate: data.candidate ?? null };
  }
  return null;
}

function validationContext(root, phase, validation) {
  if (!validation) return '';
  const command = Array.isArray(validation.command) ? validation.command.map((arg) => (/^[\w./:=@%+-]+$/.test(arg) ? arg : JSON.stringify(arg))).join(' ') : String(validation.command);
  const output = stripAnsi(validation.output).trim();
  const excerpt = output.length > 2500 ? `…${output.slice(-2500)}` : output;
  const lines = [
    '\n\nValidation receipt for this exact candidate, recorded by `riff wave validate --run`. RIFF executed the command itself and bound the result to the candidate tree, so execution is attested: do not report these checks as not run, or runtime behavior as unverified, only because you cannot execute anything read-only. Judge instead whether the checks and observations below actually cover each criterion; a criterion they do not cover is still a gap.',
    `- Command: ${command}`,
    `- Exit code: ${validation.exitCode ?? 'not recorded'}; status: ${validation.status}; candidate tree: ${validation.candidate}; run at: ${validation.at}`,
    validation.verification?.path ? `- Report: ${validation.verification.path} (verdict ${validation.verification.verdict ?? 'unknown'})` : null,
    excerpt ? `- Output excerpt:\n\`\`\`\n${excerpt}\n\`\`\`` : '- Output: (empty)',
  ];
  for (const result of validation.guardrails ?? []) lines.push(`- Guardrail ${describeResult(result).replace(/\n/g, '\n  ')}`);
  for (const lesson of validation.lessons ?? []) {
    const enforced = lesson.enforced_by;
    const how = lesson.proof ? `check ${lesson.proof.check.join(' ')} run by RIFF: fails on ${lesson.proof.before.slice(0, 12)} showing "${clip(lesson.proof.shows, 160)}", passes on this candidate` : enforced?.check ? `check not shown to fail before the fix: ${clip(enforced.evidence.cannot, 300)}` : enforced?.none ? `no check: ${clip(enforced.none, 300)}` : 'plain lesson, seen once';
    lines.push(`- Lesson "${clip(lesson.title, 120)}" (seen ${lesson.seen}): ${how}`);
  }
  for (const proof of phase.regressions ?? []) {
    lines.push(proof.cannot ? `- Regression check${proof.file ? ` ${proof.file}` : ''} not shown to fail before the fix: ${clip(proof.cannot, 300)}` : `- Regression check ${proof.file}, run by RIFF at candidate ${proof.candidate}: fails on ${proof.before.slice(0, 12)} showing "${clip(proof.shows, 160)}", passes after the fix`);
  }
  const verification = verificationSteps(root, phase, validation);
  if (verification) {
    const origin = verification.attested
      ? `${verification.report ? 'report written at this validation' : 'manifest attached to this validation'}: ${verification.file}`
      : `${verification.file}${verification.matches ? '' : `, recorded for candidate ${verification.candidate ?? 'unknown'}, not this one: treat it as earlier evidence`}`;
    lines.push(`\nVerification steps observed (${origin}):`);
    for (const step of verification.steps.slice(0, 40)) {
      const details = [step.expected && `expected: ${clip(step.expected, 200)}`, `observed: ${clip(step.observed, 300)}`, step.url && `url: ${step.url}`, step.viewport && `viewport: ${step.viewport}`, step.screenshot && `screenshot: ${step.screenshot}`].filter(Boolean).join('; ');
      lines.push(`- ${String(step.status ?? 'unknown').toUpperCase()}: ${clip(step.name, 160)}. ${details}`);
    }
    if (verification.steps.length > 40) lines.push(`- (${verification.steps.length - 40} more steps in ${verification.file})`);
  } else lines.push('\nNo verification manifest was recorded for this candidate; judge criteria that need a browser or database observation from the code and tests above.');
  return lines.filter(Boolean).join('\n');
}

// After a recorded passing review of this phase and type, a change of at most `deltaMaxLines` lines (within
// the phase's paths in a batch) is reviewed as a delta: the contract plus the diff from the passing tree.
function deltaFor(root, phase, type, candidate, previous, limits, pathspec) {
  if (!storedReviewValid(root, previous, type, previous?.candidate)) return null;
  const base = deltaBase(phase, type, candidate, previous, readJsonQuietly(root, previous.evidence.path));
  if (!base) return null;
  const lines = changedLines(root, base, candidate, pathspec);
  return lines !== null && lines <= limits.deltaMaxLines ? { base_tree: base, tree: candidate, changed_lines: lines } : null;
}

// An active phase: its frozen contract, decisions, validation receipt and the staged diff since its start.
export function phaseTarget(root, state, type, requested, candidate) {
  const phase = phaseById(state, requested);
  activePhase(state, phase);
  const previous = receiptFor(root, phase, type);
  if (previous?.status === 'fail' && previous.candidate === candidate) throw new Error(`the last ${type} review failed on this unchanged candidate; correct it first`);
  const limits = reviewLimits(root);
  if (failedRounds(phase, type) >= limits.maxFailedRounds) throw new Error(roundCapMessage(root, phase, type, limits));
  const validation = requireValidation(root, phase, candidate);
  // Deferred findings and accepted residual risks wait for a human at delivery; re-reporting them would block every round.
  const deferred = observationList(state).filter((finding) => finding.status === 'expert_review' && finding.phase === phase.id);
  const deferredText = deferred.length ? `\n\nAlready deferred to a human expert or accepted as known residual risks before delivery (don't report these again unless this candidate makes them worse):\n${deferred.map((finding) => `- ${finding.severity}: ${finding.summary}${finding.what_could_happen ? `. ${finding.what_could_happen}` : ''}`).join('\n')}` : '';
  // In a batch the candidate also holds the other phases' changes; show this phase's owned paths and say so.
  const siblings = (state.activeWave?.batch ?? []).filter((id) => id !== phase.id);
  const scoped = siblings.length > 0 && phase.owns?.length > 0;
  const batchText = scoped ? `\n\nThis phase is built in one candidate together with ${siblings.join(', ')}, which are reviewed separately. The diff below is limited to this phase's owned paths (${phase.owns.join(', ')}); read other files when needed and report only breakage this phase causes or suffers.` : '';
  const pathspec = scoped ? phase.owns : [];
  // A functional answer must judge each line frozen in the state at activation, not the current roadmap text.
  const functional = type === 'functional';
  expectCriteria(functional ? phase.done_when ?? [] : null);
  const delta = deltaFor(root, phase, type, candidate, previous, limits, pathspec);
  const changeText = delta
    ? `\n\nThis is a delta review. The tree ${delta.base_tree} already passed a ${type} review of this phase against the same contract; the diff below (${delta.changed_lines} changed lines${scoped ? ' in this phase\'s owned paths' : ''}) is everything that changed since. Judge whether this change keeps every criterion met and introduces no defect. Read any file of the repository when the change depends on code outside the diff, and answer every criterion, not only those the diff touches.\n\nChange since the passing tree:\n\n${reviewDiff(root, ['diff', delta.base_tree, candidate], pathspec)}`
    : `\n\nStaged candidate against the phase start (${phase.baseCommit ?? 'baseline'}).\n\n${reviewDiff(root, ['diff', '--cached', phase.baseCommit ?? baseline(root)], pathspec)}`;
  return { candidate, phase: phase.id, ...(delta ? { artifact: { delta } } : {}), context: `${reviewPhaseContext(phase, { numbered: functional })}\nThese done_when and verify items are the contract frozen when the phase was activated. Judge against them; if ROADMAP.yaml words a criterion differently, only a recorded decision below justifies the change.${decisionsContext(phase)}${deferredText}${validationContext(root, phase, validation)}${convergenceContext(root, phase, type, candidate, limits)}${batchText}${changeText}` };
}
