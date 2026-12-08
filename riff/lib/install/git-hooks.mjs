import { chmodSync, copyFileSync, existsSync, lstatSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { run, sha, shellQuote } from '../core/cli.mjs';
import { ensureDir, frameworkDirFor, frameworkTarget, LEGACY_FRAMEWORK_DIR, LEGACY_STATE_DIR, pathExists, PLUGIN_ROOT, STATE_DIR, stateDirFor } from '../core/paths.mjs';
import { inside, localPath } from '../safety.mjs';
import { OLD_CHAINED_HOOK_LINES, OLD_GIT_HOOK_MARKER, OLD_STATE_DIR } from './migrate.mjs';

export const GIT_HOOK_MARKER = '# RIFF managed Git hook';
// The Git hooks RIFF installs in the common directory, shared by every linked worktree.
export const GIT_HOOK_NAMES = ['pre-commit', 'commit-msg', 'post-checkout'];
// The original RIFF framework's marker: its wrappers are foreign unless that framework's install was RIFF's own.
export const LEGACY_GIT_HOOK_MARKER = '# RIFF managed wrapper';
const CHAINED_HOOK_LINES = [/^# RIFF_PREVIOUS_JSON=(.+)$/m, OLD_CHAINED_HOOK_LINES[0], /^RIFF_PREVIOUS=(.+)$/m, OLD_CHAINED_HOOK_LINES[1]];

// A wrapper RIFF wrote, under this name or the old one.
export function isRiffGitHook(text) {
  return text.includes(GIT_HOOK_MARKER) || text.includes(OLD_GIT_HOOK_MARKER);
}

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
// main checkout, then the RIFF copy the project links to; block only when this checkout has RIFF
// state and no CLI or Node can run. A non-blocking hook (post-checkout) exits quietly with the status
// its chained hook left in riff_status.
export function gitHookCliResolver(frameworkDir, frameworkRoot = PLUGIN_ROOT, { blocking = true } = {}) {
  const lookup = [
    'riff_top=$(git rev-parse --show-toplevel)',
    `riff_cli="$riff_top/${frameworkDir}/bin/riff.mjs"`,
    'if [ ! -f "$riff_cli" ]; then',
    '  riff_common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)',
    `  [ -n "$riff_common" ] && riff_cli="$(dirname "$riff_common")/${frameworkDir}/bin/riff.mjs"`,
    'fi',
    `[ -f "$riff_cli" ] || riff_cli=${shellQuote(path.join(frameworkRoot, 'bin', 'riff.mjs'))}`,
  ];
  if (!blocking) return [...lookup, 'if [ ! -f "$riff_cli" ] || ! command -v node >/dev/null 2>&1; then exit "$riff_status"; fi', ''].join('\n');
  return [
    ...lookup,
    'if [ ! -f "$riff_cli" ] || ! command -v node >/dev/null 2>&1; then',
    `  if [ -f "$riff_top/${STATE_DIR}/state.json" ] || [ -f "$riff_top/${OLD_STATE_DIR}/state.json" ]; then`,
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
  let prior = null;
  if (pathExists(target)) {
    const current = readFileSync(target, 'utf8');
    const linked = lstatSync(target).isSymbolicLink();
    const currentIsOwn = !linked && isRiffGitHook(current);
    const currentIsLegacyOwn = !linked && (migration.legacyFrameworkOwned || migration.migratedState)
      && current.includes(LEGACY_GIT_HOOK_MARKER)
      && current.includes(`/${LEGACY_FRAMEWORK_DIR}/bin/riff.mjs`);
    if (!currentIsOwn && !currentIsLegacyOwn) {
      const backupDir = path.join(root, stateDirFor(root), 'git-hooks');
      ensureDir(backupDir);
      const digest = sha(current).slice(0, 12);
      prior = path.join(backupDir, `${name}.${digest}.previous`);
      localPath(root, prior);
      if (!existsSync(prior)) { copyFileSync(target, prior); chmodSync(prior, lstatSync(target).isSymbolicLink() ? statSync(target).mode & 0o777 : lstatSync(target).mode & 0o777); }
    } else {
      prior = chainedHook(current);
      for (const [migrated, previous] of [[migration.migratedState, LEGACY_STATE_DIR], [migration.migratedCodexState, OLD_STATE_DIR]]) {
        const legacyPrefix = `${path.join(root, previous)}${path.sep}`;
        if (migrated && typeof prior === 'string' && prior.startsWith(legacyPrefix)) {
          const migratedPrior = path.join(root, STATE_DIR, path.relative(path.join(root, previous), prior));
          if (pathExists(migratedPrior)) prior = migratedPrior;
        }
      }
    }
  }
  writeGitHook(target, gitHookWrapper(name, prior, frameworkDirFor(root), frameworkTarget(root) ?? PLUGIN_ROOT));
}

// The hook a RIFF wrapper chains before its own check, as the wrapper recorded it.
export function chainedHook(text) {
  const match = CHAINED_HOOK_LINES.map((line) => text.match(line)).find(Boolean);
  return match?.[1] ? JSON.parse(match[1]) : null;
}

export function gitHookWrapper(name, prior, frameworkDir, frameworkRoot) {
  // post-checkout never blocks: Git returns its status from the checkout, so RIFF's step can't fail it,
  // and a failing chained hook keeps its own status.
  if (name === 'post-checkout') {
    return `#!/bin/sh\n${GIT_HOOK_MARKER}\n# RIFF_PREVIOUS_JSON=${JSON.stringify(prior ?? '')}\nRIFF_PREVIOUS=${shellQuote(prior ?? '')}\nriff_status=0\nif [ -n "$RIFF_PREVIOUS" ] && [ -x "$RIFF_PREVIOUS" ]; then "$RIFF_PREVIOUS" "$@" || riff_status=$?; fi\n${gitHookCliResolver(frameworkDir, frameworkRoot, { blocking: false })}/usr/bin/env node "$riff_cli" hook git-post-checkout "$@" || true\nexit "$riff_status"\n`;
  }
  const arg = name === 'commit-msg' ? ' "$@"' : '';
  return `#!/bin/sh\n${GIT_HOOK_MARKER}\n# RIFF_PREVIOUS_JSON=${JSON.stringify(prior ?? '')}\nRIFF_PREVIOUS=${shellQuote(prior ?? '')}\nif [ -n "$RIFF_PREVIOUS" ] && [ -x "$RIFF_PREVIOUS" ]; then "$RIFF_PREVIOUS" "$@" || exit $?; fi\n${gitHookCliResolver(frameworkDir, frameworkRoot)}exec /usr/bin/env node "$riff_cli" hook git-${name}${arg}\n`;
}

export function writeGitHook(target, text) {
  const temporary = `${target}.riff-${process.pid}`;
  writeFileSync(temporary, text, { flag: 'wx', mode: 0o755 });
  renameSync(temporary, target);
}
