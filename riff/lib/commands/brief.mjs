import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fail } from '../core/cli.mjs';
import { gitRoot } from '../core/git.mjs';
import { withLock } from '../core/lock.mjs';
import { readState } from '../core/state.mjs';
import { makeBrief, recordReport, validateReport } from '../briefs.mjs';

export const usage = { lifecycle: [
    'riff brief make PHASE   (writes the worker brief of a phase from the template and the state)',
    'riff brief check FILE   (validates a worker report and records its missing facts)',
  ] };

function make(root, id) {
  if (!id) throw new Error('riff brief make requires a phase id');
  const relative = makeBrief(root, readState(root), id);
  process.stdout.write(`Brief for ${id} written to ${relative}.\n`);
}

function check(root, file) {
  if (!file) throw new Error('riff brief check requires the file of a worker report');
  let report;
  // A parse error can quote the file's content, so it isn't passed on.
  try { report = JSON.parse(readFileSync(path.resolve(root, file), 'utf8')); } catch (error) {
    throw new Error(error.code === 'ENOENT' ? `worker report ${file} doesn't exist` : `worker report ${file} is not valid JSON`);
  }
  withLock(root, () => {
    const state = readState(root);
    process.stdout.write(`${recordReport(root, state, validateReport(report, state))}\n`);
  });
}

export function main(tokens) {
  try {
    const root = gitRoot();
    const [action, argument] = tokens;
    if (action === 'make') make(root, argument);
    else if (action === 'check') check(root, argument);
    else throw new Error('use riff brief make PHASE or riff brief check FILE');
  } catch (error) { fail(error.message); }
}
