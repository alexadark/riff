import { existsSync } from 'node:fs';
import { clip, fail, now, optionRequired, parseOptions } from '../core/cli.mjs';
import { validationTimeoutSeconds } from '../core/config.mjs';
import { event } from '../core/events.mjs';
import { baseline, candidateTree, gitRoot } from '../core/git.mjs';
import { withLock } from '../core/lock.mjs';
import { pathsFor, readJson } from '../core/paths.mjs';
import { activePhase, activePhases, phaseById, readState, saveState } from '../core/state.mjs';
import { lessonSummary, planLesson, projectLessons, proveCheck, requireLessons, writeLesson } from '../lessons.mjs';
import { localPath } from '../safety.mjs';

export const usage = { lifecycle: [
    "riff lesson list",
    "riff lesson record --file .riff-data/lesson.json",
    "riff lesson check [--since REF]",
    "riff lesson prove --file test/x.test.mjs --check '[\"node\",\"--test\",\"test/x.test.mjs\"]' --shows \"failure text\" [--before REF] [--phase ID]   (or --cannot REASON)",
  ] };

function cmdLesson(tokens) {
  const root = gitRoot();
  const action = tokens[0] ?? 'list';
  const options = parseOptions(tokens.slice(1));
  const tracked = existsSync(pathsFor(root).state);
  // A checkout without RIFF state (a worker's worktree) writes its taste and gains no state folder.
  const locked = (work) => (tracked ? withLock(root, work) : work());
  if (action === 'list') {
    process.stdout.write(`${JSON.stringify(projectLessons(root).map(lessonSummary), null, 2)}\n`);
  } else if (action === 'check') {
    const checked = requireLessons(root, options.since ?? baseline(root), candidateTree(root), { run: true, timeoutSeconds: validationTimeoutSeconds(root, options) });
    process.stdout.write(`${checked.length} changed lesson(s) checked.\n`);
  } else if (action === 'record') {
    const read = () => planLesson(root, readJson(localPath(root, optionRequired(options, 'file'))));
    const planned = read();
    const { enforced_by: enforced } = planned.data;
    // The proof can run for a while; it holds no lock.
    const proof = enforced?.check && !enforced.evidence.cannot
      ? proveCheck(root, { candidate: candidateTree(root), file: enforced.file, check: enforced.check, before: enforced.evidence.before, shows: enforced.evidence.shows, timeoutSeconds: validationTimeoutSeconds(root, options) }) : null;
    locked(() => {
      const plan = read();
      if (plan.data.seen !== planned.data.seen) throw new Error(`lesson "${plan.input.title}" changed while its check ran; record it again`);
      if (proof) plan.data.enforced_by.evidence.before = proof.before;
      writeLesson(root, plan);
      if (tracked) event(root, 'lesson_recorded', { title: clip(plan.input.title, 160), seen: plan.data.seen, enforced: plan.data.enforced_by?.rung ?? (plan.data.enforced_by ? 'none' : null) });
      process.stdout.write(`Lesson recorded in ${plan.topic}, seen ${plan.data.seen}.${proof ? ` Its check fails on ${proof.before.slice(0, 12)} and passes on the candidate.` : ''}\n${plan.existing ? 'The entry text is unchanged; amend it by hand when the rule changed.\n' : `Link ${plan.topic} from taste.md when it is a new topic.\n`}Stage it with the candidate.\n`);
    });
  } else if (action === 'prove') {
    // Settle where the result goes before the proof runs; a parked phase can still be completed by the owner.
    const phaseFor = (state) => {
      const phase = options.phase ? phaseById(state, options.phase) : state.activeWave?.batch?.length > 1 ? null : activePhases(state)[0];
      if (phase && phase.status !== 'parked') activePhase(state, phase);
      return phase;
    };
    if (tracked) phaseFor(readState(root));
    let entry;
    if (options.cannot !== undefined) {
      const reason = String(options.cannot).trim();
      if (options.cannot === true || reason.length < 10) throw new Error('--cannot must state the reason the check cannot be shown failing before the fix (at least 10 characters)');
      entry = { file: options.file ?? null, cannot: reason };
      process.stdout.write(`The regression check cannot be shown failing before the fix: ${reason}\n`);
    } else {
      entry = proveCheck(root, { candidate: candidateTree(root), before: options.before, file: optionRequired(options, 'file'), check: JSON.parse(optionRequired(options, 'check')), shows: optionRequired(options, 'shows'), timeoutSeconds: validationTimeoutSeconds(root, options) });
      process.stdout.write(`${entry.file} fails on ${entry.before.slice(0, 12)} and passes on the candidate ${entry.candidate.slice(0, 12)}.\nOutput before the fix:\n${entry.output}\n`);
    }
    if (!tracked) process.stdout.write('Not stored: this checkout has no RIFF state. Quote it in the report.\n');
    if (tracked) locked(() => {
      const state = readState(root);
      const phase = phaseFor(state);
      if (phase) {
        phase.regressions = [...(phase.regressions ?? []), { ...entry, at: now() }];
        saveState(root, state);
      }
      event(root, 'regression_check', { phase: phase?.id ?? null, ...entry, output: undefined });
      if (!phase) process.stdout.write('No single active phase: kept in the event log; quote it in the report, or pass --phase ID.\n');
    });
  } else throw new Error('use lesson list, lesson record --file FILE, lesson check [--since REF], or lesson prove --file FILE --check ARGV --shows TEXT [--before REF] | --cannot REASON');
}

export function main(tokens) {
  try { cmdLesson(tokens); } catch (error) { fail(error.message); }
}
