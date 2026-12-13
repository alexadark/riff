import { copyFileSync, cpSync, existsSync, lstatSync, readdirSync, readlinkSync, renameSync, symlinkSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { now } from '../core/cli.mjs';
import { lockHeld } from '../core/lock.mjs';
import { ensureDir, FRAMEWORK_DIR, LEGACY_FRAMEWORK_DIR, LEGACY_STATE_DIR, pathExists, PLUGIN_ROOT, readJson, STATE_DIR, stateDirFor } from '../core/paths.mjs';

// Names this framework used before it was called riff. Only the code that moves old installations names them:
// this module, and the modules that import these constants to recognize and replace what they named.
export const OLD_STATE_DIR = '.riff-codex-state';
export const OLD_FRAMEWORK_DIR = '.riff-codex';
export const OLD_HOOK_ID = 'riff-codex-hook:';
export const OLD_SKILL_PREFIX = 'riff-codex-';
export const OLD_GIT_HOOK_MARKER = '# RIFF Codex managed wrapper';
// Where a wrapper of the old name recorded the hook it chains.
export const OLD_CHAINED_HOOK_LINES = [/^# RIFF_CODEX_PREVIOUS_JSON=(.+)$/m, /^RIFF_CODEX_PREVIOUS=(.+)$/m];

export function symlinkResolvesTo(link, expected) {
  try {
    return lstatSync(link).isSymbolicLink() && path.resolve(path.dirname(link), readlinkSync(link)) === expected;
  } catch {
    return false;
  }
}

export function legacyStateOwnership(root) {
  let config;
  try { config = readJson(path.join(root, LEGACY_STATE_DIR, 'config.json'), false); }
  catch { return { owned: false, preserveHookApproval: false }; }
  const cli = String(config?.managed?.cli ?? '');
  const pluginRoot = config?.managed?.pluginRoot ? path.resolve(String(config.managed.pluginRoot)) : null;
  const owned = cli === `${LEGACY_FRAMEWORK_DIR}/bin/riff.mjs` && pluginRoot === PLUGIN_ROOT;
  const preserveHookApproval = owned
    && typeof config?.hooks?.approvedHash === 'string'
    && config.hooks.approvedHash.length > 0
    && config.hooks.approvedHash === config?.managed?.hooksHash;
  return { owned, preserveHookApproval };
}

export function migrateLegacyInstall(root) {
  const legacyFramework = path.join(root, LEGACY_FRAMEWORK_DIR);
  const framework = path.join(root, FRAMEWORK_DIR);
  const legacyState = path.join(root, LEGACY_STATE_DIR);
  const state = path.join(root, STATE_DIR);
  const changes = [];
  const legacyFrameworkOwned = symlinkResolvesTo(legacyFramework, PLUGIN_ROOT);
  const ownership = legacyStateOwnership(root);
  let migratedState = false;

  if (!pathExists(framework) && legacyFrameworkOwned) {
    renameSync(legacyFramework, framework);
    changes.push(`${LEGACY_FRAMEWORK_DIR} -> ${FRAMEWORK_DIR}`);
  } else if (symlinkResolvesTo(framework, PLUGIN_ROOT) && legacyFrameworkOwned) {
    unlinkSync(legacyFramework);
    changes.push(`removed obsolete ${LEGACY_FRAMEWORK_DIR} Codex link`);
  }

  if (!pathExists(state) && !pathExists(path.join(root, OLD_STATE_DIR)) && pathExists(legacyState) && ownership.owned) {
    if (lstatSync(legacyState).isSymbolicLink()) throw new Error('owned legacy state must be a real directory before migration');
    renameSync(legacyState, state);
    migratedState = true;
    changes.push(`${LEGACY_STATE_DIR} -> ${STATE_DIR}`);
  }
  return {
    changes,
    legacyFrameworkOwned,
    migratedState,
    preserveHookApproval: migratedState && ownership.preserveHookApproval,
  };
}

// Move .riff-codex-state to .riff-data once no phase is running, after a full backup.
// The old name stays as a link to the new directory until `riff relink` removes it.
export function migrateCodexNames(root, migration) {
  const previous = path.join(root, OLD_STATE_DIR);
  if (stateDirFor(root) !== OLD_STATE_DIR) return migration;
  const defer = (reason) => ({ ...migration, deferred: reason });
  const state = readJson(path.join(previous, 'state.json'), false);
  const active = state?.phases?.find((phase) => phase.status === 'active');
  if (active || state?.activeWave) return defer(`phase ${active?.id ?? state.activeWave.phase ?? 'wave'} is active; run resync again after it finishes`);
  if (lockHeld(path.join(previous, 'write.lock'))) return defer('another RIFF command holds the state lock');
  if (pathExists(path.join(root, STATE_DIR))) throw new Error(`${STATE_DIR} already exists and is not a directory; preserving it`);
  const config = readJson(path.join(previous, 'config.json'), false);
  const backup = path.join(previous, 'backups', `riff-codex-state-${now().replace(/[:.]/g, '-')}`);
  ensureDir(backup);
  for (const entry of readdirSync(previous)) {
    if (entry !== 'backups') cpSync(path.join(previous, entry), path.join(backup, entry), { recursive: true, verbatimSymlinks: true });
  }
  const hooks = path.join(root, '.codex', 'hooks.json');
  if (existsSync(hooks)) copyFileSync(hooks, path.join(backup, 'codex-hooks.json'));
  renameSync(previous, path.join(root, STATE_DIR));
  symlinkSync(STATE_DIR, previous);
  const approved = config?.hooks?.approvedHash;
  return {
    ...migration,
    changes: [...migration.changes, `${OLD_STATE_DIR} -> ${STATE_DIR} (backup in ${path.join(STATE_DIR, path.relative(previous, backup))})`],
    migratedCodexState: true,
    preserveHookApproval: migration.preserveHookApproval || (typeof approved === 'string' && approved.length > 0 && approved === config?.managed?.hooksHash),
  };
}

export function reportMigration(migration) {
  if (migration.changes.length) process.stdout.write(`Migrated existing RIFF installation: ${migration.changes.join(', ')}.\n`);
  if (migration.deferred) process.stdout.write(`Kept ${OLD_STATE_DIR}/ for now: ${migration.deferred}.\n`);
}
