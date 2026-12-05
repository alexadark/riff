import { fail, parseOptions } from '../core/cli.mjs';
import { gitRoot } from '../core/git.mjs';
import { reportMigration } from '../install/migrate.mjs';
import { syncManaged } from '../install/sync.mjs';

export const usage = [
  "riff resync [--record-hooks-approved]",
];

function cmdResync(tokens) {
  const options = parseOptions(tokens);
  const root = gitRoot(options.project_root ?? process.cwd());
  let result;
  try { result = syncManaged(root, { resync: true, recordApproval: options.record_hooks_approved }); }
  catch (error) { fail(error.message); }
  reportMigration(result.migration);
  process.stdout.write(`RIFF managed files repaired. Foreign hook entries and chained Git hooks were preserved.\n${result.config.hooks?.source === 'system' ? 'System policy selected; no duplicate project hooks or manual approval marker.' : 'Run /hooks if the managed hook hash changed.'}\n`);
}

export const main = cmdResync;
