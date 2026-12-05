import path from 'node:path';
import { fail, now, optionRequired, parseOptions } from '../core/cli.mjs';
import { event } from '../core/events.mjs';
import { gitRoot } from '../core/git.mjs';
import { withLock } from '../core/lock.mjs';
import { PLUGIN_ROOT, readJson } from '../core/paths.mjs';
import { activePhase, phaseById, readState, saveState } from '../core/state.mjs';
import { decideImprovement, ideasFile, parseProposals, readIdeas, recordImprovements } from '../improvements.mjs';
import { localPath } from '../safety.mjs';

export const usage = { lifecycle: [
    "riff improve record --phase phase-1 --file .riff-data/improvements.json",
    "riff improve list [--target project|riff]",
    "riff improve decide --id ID --status taken|dismissed [--note REASON]",
  ] };

function cmdImprove(tokens) {
  const root = gitRoot();
  const action = tokens[0] ?? 'list';
  const options = parseOptions(tokens.slice(1));
  const ideas = ideasFile(path.dirname(PLUGIN_ROOT));
  if (action === 'list') {
    const target = options.target ?? 'project';
    if (!['project', 'riff'].includes(target)) throw new Error('--target must be project or riff');
    const items = target === 'riff' ? readIdeas(ideas) : readState(root).improvements ?? [];
    process.stdout.write(`${JSON.stringify(items)}\n`);
    return;
  }
  if (!['record', 'decide'].includes(action)) throw new Error('use improve record --phase ID --file FILE, improve list [--target project|riff], or improve decide --id ID --status taken|dismissed');
  withLock(root, () => {
    const state = readState(root);
    if (action === 'decide') {
      const item = decideImprovement(state, { id: optionRequired(options, 'id'), status: optionRequired(options, 'status'), note: options.note, at: now() });
      saveState(root, state);
      event(root, 'improvement_decided', { id: item.id, status: item.status });
      process.stdout.write(`${item.id} ${item.status}.\n`);
      return;
    }
    const phase = phaseById(state, optionRequired(options, 'phase'));
    // The owner can complete a parked phase with accepted risks, so its pass must be recordable too.
    if (phase.status !== 'parked') activePhase(state, phase);
    const proposals = parseProposals(readJson(localPath(root, optionRequired(options, 'file'))));
    const { recorded, skipped } = recordImprovements({ state, phase, proposals, project: state.project?.name || path.basename(root), ideas, at: now() });
    saveState(root, state);
    event(root, 'improvement_pass', { phase: phase.id, recorded: recorded.map((entry) => entry.id), skipped: skipped.length });
    const lines = [`Improvement pass recorded for ${phase.id}: ${recorded.length} new, ${skipped.length} duplicate.`];
    for (const entry of recorded) lines.push(`  ${entry.id} [${entry.target}] ${entry.title}`);
    for (const entry of skipped) lines.push(`  skipped duplicate of ${entry.duplicateOf}: ${entry.title}`);
    process.stdout.write(`${lines.join('\n')}\n`);
  });
}

export function main(tokens) {
  try { cmdImprove(tokens); } catch (error) { fail(error.message); }
}
