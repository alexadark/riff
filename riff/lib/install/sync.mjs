import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { now, riffVersion, run } from '../core/cli.mjs';
import { AUTONOMY_MODES } from '../core/config.mjs';
import { event } from '../core/events.mjs';
import { withFileLock, withLock } from '../core/lock.mjs';
import { ensureDir, FRAMEWORK_DIR, frameworkDirFor, frameworkTarget, pathsFor, readJson, stateDirFor, writeJson } from '../core/paths.mjs';
import { baseState } from '../core/state.mjs';
import { hooksHash } from '../hosts/hooks/codex.mjs';
import { writeClaudeSettings } from '../hosts/install/claude.mjs';
import { exposeSkills, writeCodexHooks } from '../hosts/install/codex.mjs';
import { inside, localPath } from '../safety.mjs';
import { installGitHook } from './git-hooks.mjs';
import { ensureFrameworkLink, excludeLocalState } from './links.mjs';
import { migrateCodexNames, migrateLegacyInstall } from './migrate.mjs';
import { installationPreflight } from './preflight.mjs';
import { registerDashboardProject } from './registry.mjs';
import { installedVersionAt } from './versions.mjs';

export function syncManaged(root, options = {}) {
  installationPreflight(root);
  const installLock = path.resolve(run('git', ['rev-parse', '--path-format=absolute', '--git-path', 'riff-install.lock'], { cwd: root }));
  const common = realpathSync(run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root }));
  localPath(inside(root, installLock) ? root : common, installLock);
  return withFileLock(installLock, () => {
    const migration = migrateCodexNames(root, migrateLegacyInstall(root));
    return withLock(root, () => syncManagedUnlocked(root, { ...options, migration }));
  });
}

export function syncManagedUnlocked(root, options) {
  const migration = options.migration ?? migrateLegacyInstall(root);
  const files = pathsFor(root);
  ensureFrameworkLink(root);
  // Skills name .riff-cli, so a project that still keeps the state folder of the old name gets the link too.
  ensureFrameworkLink(root, FRAMEWORK_DIR);
  excludeLocalState(root);
  ensureDir(files.riff);
  ensureDir(files.receipts);
  ensureDir(path.dirname(files.hooks));
  let config = readJson(files.config, false);
  if (!config) {
    config = {
      version: 1,
      language: options.language ?? 'en',
      artifactLanguage: options.artifactLanguage ?? 'en',
      project: { scope: options.scope ?? 'production' },
      preferences: { explanation: options.explanation ?? 'simple', autonomy: options.autonomy ?? 'loop' },
      notifications: { channel: 'codex' },
      hooks: { approvedHash: null },
      onboarding: { completedAt: options.configured ? now() : null },
      managed: {},
    };
  }
  if (config.version !== 1) throw new Error(`unsupported ${stateDirFor(root)}/config.json version`);
  // `riff.version` is the version the project runs: recorded once from the installed copy its link resolves to,
  // changed only by `riff use`, read when a missing link is recreated. A link to a working checkout records nothing.
  const linked = installedVersionAt(path.join(root, FRAMEWORK_DIR));
  if (!config.riff?.version && linked) config.riff = { ...(config.riff ?? {}), version: linked };
  config.preferences ??= {};
  if (options.autonomy) config.preferences = { ...config.preferences, autonomy: options.autonomy };
  config.preferences.autonomy ??= 'loop';
  if (!AUTONOMY_MODES.has(config.preferences.autonomy)) throw new Error('autonomy must be loop or guided');
  const { merged, systemPolicy } = writeCodexHooks(root, files, migration);
  const currentHash = hooksHash(merged);
  const claudeSettings = writeClaudeSettings(root);
  const preservedSkills = exposeSkills(root, migration);
  config.managed = { ...(config.managed ?? {}), version: riffVersion(), pluginRoot: frameworkTarget(root), cli: `${frameworkDirFor(root)}/bin/riff.mjs`, hooksHash: currentHash, claudeHooksHash: hooksHash(claudeSettings), preservedSkills };
  config.hooks ??= { approvedHash: null };
  config.hooks.source = systemPolicy ? 'system' : 'project';
  if (options.recordApproval || migration.preserveHookApproval) config.hooks.approvedHash = currentHash;
  else if (config.hooks.approvedHash !== currentHash) config.hooks.approvedHash = null;
  if (options.language) config.language = options.language;
  if (options.artifactLanguage) config.artifactLanguage = options.artifactLanguage;
  if (options.scope) config.project = { ...(config.project ?? {}), scope: options.scope };
  if (options.explanation) config.preferences = { ...(config.preferences ?? {}), explanation: options.explanation };
  if (options.configured) config.onboarding = { completedAt: now() };
  writeJson(files.config, config);
  if (!existsSync(files.state)) writeJson(files.state, baseState());
  if (!existsSync(files.events)) writeFileSync(files.events, '');
  installGitHook(root, 'pre-commit', migration);
  installGitHook(root, 'commit-msg', migration);
  registerDashboardProject(root);
  event(root, options.resync ? 'resync' : 'init', { version: riffVersion(), hooks_hash: currentHash });
  return { config, hooks: merged, migration };
}
