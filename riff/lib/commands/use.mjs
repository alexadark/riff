import { spawnSync } from 'node:child_process';
import { lstatSync, renameSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { fail, parseOptions } from '../core/cli.mjs';
import { gitRoot } from '../core/git.mjs';
import { withLock } from '../core/lock.mjs';
import { FRAMEWORK_DIR, frameworkDirFor, pathExists, pathsFor, readJson, writeJson } from '../core/paths.mjs';
import { activeWork } from '../install/relink.mjs';
import { ensureVersion } from '../install/versions.mjs';

export const usage = [
  "riff use VERSION   (switch this project to an installed RIFF version and record it; refused while a phase is active)",
];

// One VERSION and, besides it, only --project-root: any other token, --help included, prints the usage and changes nothing.
function cmdUse(tokens) {
  const options = parseOptions(tokens);
  const version = options._[0];
  const unknown = tokens.some((token) => token.startsWith('-') && token !== '--project-root');
  if (!version || options._.length > 1 || unknown) fail('usage: riff use VERSION');
  const root = gitRoot(options.project_root ?? process.cwd());
  const files = pathsFor(root);
  if (frameworkDirFor(root) !== FRAMEWORK_DIR) fail('this project still uses the old RIFF names; run riff relink first');
  if (pathExists(files.framework) && !lstatSync(files.framework).isSymbolicLink()) fail(`${FRAMEWORK_DIR} is not a link; preserving it`);
  try {
    const busy = activeWork(root);
    if (busy) throw new Error(`${busy}; switch versions once it is finished`);
    const dir = ensureVersion(version);
    withLock(root, () => {
      const config = readJson(files.config);
      config.riff = { ...(config.riff ?? {}), version };
      writeJson(files.config, config);
      const temporary = path.join(root, `${FRAMEWORK_DIR}.tmp-${process.pid}`);
      symlinkSync(dir, temporary);
      renameSync(temporary, files.framework);
    });
  } catch (error) { fail(error.message); }
  // The version's own code rewrites the hooks, skill links and settings that point at it.
  const resync = spawnSync(process.execPath, [path.join(files.framework, 'bin', 'riff.mjs'), 'resync'], { cwd: root, encoding: 'utf8' });
  if (resync.status !== 0) fail(`switched to RIFF ${version}, but its resync failed:\n${resync.stderr}${resync.stdout}`);
  process.stdout.write(`This project now uses RIFF ${version}; recorded in ${path.relative(root, files.config)}.\n`);
}

export const main = cmdUse;
