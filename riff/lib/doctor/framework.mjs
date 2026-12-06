import { lstatSync, realpathSync } from 'node:fs';
import { frameworkDirFor, STATE_DIR, stateDirFor } from '../core/paths.mjs';
import { OLD_STATE_DIR } from '../install/migrate.mjs';
import { compareVersions, installedVersions, isInstalledCopy, versionOf } from '../install/versions.mjs';

export const order = 90;

// The RIFF copy the project runs, its version and the newer versions installed on this machine.
export function check(context) {
  const { root, files, add } = context;
  const name = frameworkDirFor(root);
  try {
    if (!lstatSync(files.framework).isSymbolicLink()) throw new Error(`${name} is not a link to RIFF`);
    const target = realpathSync(files.framework);
    const version = versionOf(target);
    if (!version) throw new Error(`${name} -> ${target} holds no RIFF`);
    if (isInstalledCopy(target)) add('ok', 'framework', `${name} -> RIFF ${version} installed in ${target}`);
    else add('warn', 'framework', `${name} -> ${target}, a working checkout of RIFF ${version}: edits there reach this project. Run riff relink when no phase is active to use an installed copy`);
    const newer = installedVersions().filter((candidate) => compareVersions(candidate, version) > 0);
    add('ok', 'RIFF versions', newer.length ? `in use ${version}; newer installed: ${newer.join(', ')} (switch with riff use VERSION when no phase is active)` : `in use ${version}; no newer version installed`);
    if (stateDirFor(root) === OLD_STATE_DIR) add('warn', 'layout', `pre-rename ${OLD_STATE_DIR}/; run riff relink when no phase is active to move it to ${STATE_DIR}/`);
  } catch (error) { add('error', 'framework', error.message); }
}
