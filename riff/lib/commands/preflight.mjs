import { existsSync } from 'node:fs';
import { fail } from '../core/cli.mjs';
import { event } from '../core/events.mjs';
import { gitRoot } from '../core/git.mjs';
import { pathsFor } from '../core/paths.mjs';
import { formatAccessResult, preflight, RUN_CONTRACT_FILE } from '../run-contract.mjs';

export const usage = [
  'riff preflight',
];

// Tests every access the run contract lists for a phase that isn't finished, one line each, and lists the human
// gestures to make before launch. Exits non-zero when an access is missing. Never prints a credential value.
function cmdPreflight() {
  const root = gitRoot();
  const checked = preflight(root);
  if (!checked) { process.stdout.write(`No run contract (${RUN_CONTRACT_FILE}); nothing to test.\n`); return; }
  const { results, gestures } = checked;
  const missing = results.filter((result) => !result.ok);
  const lines = results.length ? results.map(formatAccessResult) : ['No access is needed by an unfinished phase.'];
  if (gestures.length) lines.push('', 'Human gestures before launch:', ...gestures.map((gesture) => `${gesture.id ?? '-'} ${gesture.what} (${gesture.phases.join(', ')})`));
  lines.push('', missing.length ? `${missing.length} of ${results.length} access(es) missing; a wave won't start until they are provided.` : `All ${results.length} access(es) ok.`);
  process.stdout.write(`${lines.join('\n')}\n`);
  if (existsSync(pathsFor(root).riff)) event(root, 'preflight_checked', { checked: results.length, missing: missing.map((result) => result.id) });
  process.exitCode = missing.length ? 1 : 0;
}

export function main() {
  try { cmdPreflight(); } catch (error) { fail(error.message); }
}
