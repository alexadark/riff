import { lstatSync, readlinkSync } from 'node:fs';
import path from 'node:path';
import { CODEX_STATE_DIR, frameworkDirFor, PLUGIN_ROOT, STATE_DIR, stateDirFor } from '../core/paths.mjs';

export const order = 90;

export function check(context) {
  const { root, files, add } = context;
  try {
    const framework = lstatSync(files.framework);
    const resolved = path.resolve(root, readlinkSync(files.framework));
    if (!framework.isSymbolicLink() || resolved !== PLUGIN_ROOT) throw new Error(`expected ${frameworkDirFor(root)} -> ${PLUGIN_ROOT}`);
    add('ok', 'framework symlink', `${frameworkDirFor(root)} -> ${PLUGIN_ROOT}`);
    if (stateDirFor(root) === CODEX_STATE_DIR) add('warn', 'layout', `pre-rename ${CODEX_STATE_DIR}/; run riff resync when no phase is active to move it to ${STATE_DIR}/ with a backup`);
  } catch (error) { add('error', 'framework symlink', error.message); }
}
