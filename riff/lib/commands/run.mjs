import { fail, parseOptions } from '../core/cli.mjs';
import { gitRoot } from '../core/git.mjs';
import { withLock } from '../core/lock.mjs';
import { readState, saveState } from '../core/state.mjs';
import { closeRun, currentRun, lastRunId } from '../run.mjs';

export const usage = { lifecycle: [
    "riff run status [--json]",
    "riff run close",
  ] };

const listed = (values, format) => (Object.keys(values ?? {}).length ? Object.entries(values).map(format).join(', ') : 'none');

function noRun(state) {
  const last = lastRunId(state);
  return `No run is open.${last ? ` Last run: R-${String(last).padStart(4, '0')}.` : ''}\n`;
}

function status(root, options) {
  const state = readState(root);
  if (options.json) { process.stdout.write(`${JSON.stringify(state.runs ?? { current: null, last_id: 0 }, null, 2)}\n`); return; }
  const run = currentRun(state);
  if (!run) { process.stdout.write(noRun(state)); return; }
  process.stdout.write([
    `Run ${run.id} open since ${run.started_at ?? 'an unknown time'}`,
    `Reviews: ${listed(run.review_counts, ([profile, count]) => `${profile} ${count}`)}`,
    `Skipped reviewers: ${listed(run.skipped_reviewers, ([profile, reason]) => `${profile} (${reason})`)}`,
  ].join('\n') + '\n');
}

function close(root) {
  withLock(root, () => {
    const state = readState(root);
    const run = closeRun(root, state);
    if (!run) { process.stdout.write(noRun(state)); return; }
    saveState(root, state);
    process.stdout.write(`Closed run ${run.id}.\n`);
  });
}

export function main(tokens) {
  try {
    const root = gitRoot();
    const action = tokens[0] ?? 'status';
    if (action === 'status') status(root, parseOptions(tokens.slice(1)));
    else if (action === 'close') close(root);
    else throw new Error('use riff run status [--json] or riff run close');
  } catch (error) { fail(error.message); }
}
