import { chmodSync, copyFileSync, existsSync, lstatSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { run, sha, shellQuote } from '../core/cli.mjs';
import { CODEX_STATE_DIR, ensureDir, frameworkDirFor, LEGACY_FRAMEWORK_DIR, LEGACY_STATE_DIR, pathExists, PLUGIN_ROOT, STATE_DIR, stateDirFor } from '../core/paths.mjs';
import { inside, localPath } from '../safety.mjs';

export const GIT_HOOK_MARKER = '# RIFF Codex managed wrapper';
export const LEGACY_GIT_HOOK_MARKER = '# RIFF managed wrapper';

export function gitHooksDir(root) {
  const directory = path.resolve(run('git', ['rev-parse', '--path-format=absolute', '--git-path', 'hooks'], { cwd: root }));
  const common = realpathSync(run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root }));
  if (!inside(root, directory) && !inside(common, directory)) throw new Error('Git hooks directory is outside the project and Git common directory');
  localPath(inside(root, directory) ? root : common, directory);
  // A core.hooksPath inside the project (husky, .githooks) is usually tracked: RIFF's wrapper holds
  // machine-local paths and would break commits in every other clone.
  if (inside(root, directory) && !inside(common, directory)) {
    const relative = path.relative(root, directory);
    const tracked = run('git', ['ls-files', '--', relative], { cwd: root });
    if (tracked) throw new Error(`Git hooks directory ${relative} (core.hooksPath) is tracked by Git; RIFF will not write machine-local wrappers into tracked files. Call the RIFF CLI from those hooks (node .riff-cli/bin/riff.mjs hook git-pre-commit, and hook git-commit-msg "$1"), or unset core.hooksPath, then run RIFF again`);
  }
  return directory;
}

// Git hooks live in the common directory and run in every linked worktree, where the
// machine-local framework link is absent. Resolve the CLI from this checkout, then the
// main checkout, then the absolute install path; block only when this checkout has RIFF
// state and no CLI or Node can run.
export function gitHookCliResolver(frameworkDir) {
  return [
    'riff_top=$(git rev-parse --show-toplevel)',
    `riff_cli="$riff_top/${frameworkDir}/bin/riff.mjs"`,
    'if [ ! -f "$riff_cli" ]; then',
    '  riff_common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)',
    `  [ -n "$riff_common" ] && riff_cli="$(dirname "$riff_common")/${frameworkDir}/bin/riff.mjs"`,
    'fi',
    `[ -f "$riff_cli" ] || riff_cli=${shellQuote(path.join(PLUGIN_ROOT, 'bin', 'riff.mjs'))}`,
    'if [ ! -f "$riff_cli" ] || ! command -v node >/dev/null 2>&1; then',
    `  if [ -f "$riff_top/${STATE_DIR}/state.json" ] || [ -f "$riff_top/${CODEX_STATE_DIR}/state.json" ]; then`,
    '    echo "RIFF: this checkout has RIFF state but the RIFF CLI or Node is unavailable; run riff resync in the main checkout, or commit with --no-verify if you accept skipping RIFF checks." >&2',
    '    exit 1',
    '  fi',
    '  echo "RIFF: CLI unavailable and no RIFF state in this checkout; skipping RIFF Git checks." >&2',
    '  exit 0',
    'fi',
    '',
  ].join('\n');
}

export function installGitHook(root, name, migration) {
  const directory = gitHooksDir(root);
  ensureDir(directory);
  const target = path.join(directory, name);
  const backupDir = path.join(root, stateDirFor(root), 'git-hooks');
  ensureDir(backupDir);
  let prior = null;
  if (pathExists(target)) {
    const current = readFileSync(target, 'utf8');
    const linked = lstatSync(target).isSymbolicLink();
    const currentIsCodex = !linked && current.includes(GIT_HOOK_MARKER);
    const currentIsLegacyCodex = !linked && (migration.legacyFrameworkOwned || migration.migratedState)
      && current.includes(LEGACY_GIT_HOOK_MARKER)
      && current.includes(`/${LEGACY_FRAMEWORK_DIR}/bin/riff.mjs`);
    if (!currentIsCodex && !currentIsLegacyCodex) {
      const digest = sha(current).slice(0, 12);
      prior = path.join(backupDir, `${name}.${digest}.previous`);
      localPath(root, prior);
      if (!existsSync(prior)) { copyFileSync(target, prior); chmodSync(prior, lstatSync(target).isSymbolicLink() ? statSync(target).mode & 0o777 : lstatSync(target).mode & 0o777); }
    } else {
      const match = current.match(/^# RIFF_CODEX_PREVIOUS_JSON=(.+)$/m) ?? current.match(/^(?:RIFF_CODEX_PREVIOUS|RIFF_PREVIOUS)=(.+)$/m);
      prior = match?.[1] ? JSON.parse(match[1]) : null;
      for (const [migrated, previous] of [[migration.migratedState, LEGACY_STATE_DIR], [migration.migratedCodexState, CODEX_STATE_DIR]]) {
        const legacyPrefix = `${path.join(root, previous)}${path.sep}`;
        if (migrated && typeof prior === 'string' && prior.startsWith(legacyPrefix)) {
          const migratedPrior = path.join(root, STATE_DIR, path.relative(path.join(root, previous), prior));
          if (pathExists(migratedPrior)) prior = migratedPrior;
        }
      }
    }
  }
  const previousLine = shellQuote(prior ?? '');
  const arg = name === 'commit-msg' ? ' "$@"' : '';
  const wrapper = `#!/bin/sh\n${GIT_HOOK_MARKER}\n# RIFF_CODEX_PREVIOUS_JSON=${JSON.stringify(prior ?? '')}\nRIFF_CODEX_PREVIOUS=${previousLine}\nif [ -n "$RIFF_CODEX_PREVIOUS" ] && [ -x "$RIFF_CODEX_PREVIOUS" ]; then "$RIFF_CODEX_PREVIOUS" "$@" || exit $?; fi\n${gitHookCliResolver(frameworkDirFor(root))}exec /usr/bin/env node "$riff_cli" hook git-${name}${arg}\n`;
  const temporary = `${target}.riff-${process.pid}`;
  writeFileSync(temporary, wrapper, { flag: 'wx', mode: 0o755 });
  renameSync(temporary, target);
}
