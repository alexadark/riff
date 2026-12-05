import { lstatSync, readdirSync, readlinkSync, realpathSync, symlinkSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { ensureDir, frameworkDirFor, LEGACY_FRAMEWORK_DIR, PLUGIN_ROOT, readJson, writeJson } from '../../core/paths.mjs';
import { managedHookPolicy } from '../../managed-hooks.mjs';
import { mergeHooks } from '../hooks/codex.mjs';

// The project's .codex/hooks.json: RIFF's entries merged beside foreign ones, or left out when a system policy runs them.
export function writeCodexHooks(root, files, migration) {
  const existingHooks = readJson(files.hooks, false);
  const projectCli = `$(git rev-parse --show-toplevel)/${frameworkDirFor(root)}/bin/riff.mjs`;
  const systemPolicy = managedHookPolicy(root, PLUGIN_ROOT);
  const merged = mergeHooks(existingHooks, projectCli, migration.legacyFrameworkOwned || migration.migratedState, Boolean(systemPolicy));
  writeJson(files.hooks, merged);
  return { merged, systemPolicy };
}

export function exposeSkills(root, migration) {
  const source = path.join(PLUGIN_ROOT, 'skills');
  const destination = path.join(root, '.agents', 'skills');
  ensureDir(destination);
  const preserved = [];
  for (const name of readFileNames(source)) {
    const target = path.join(destination, `riff-codex-${name}`);
    const desiredTarget = path.join(root, frameworkDirFor(root), 'skills', name);
    const desired = path.relative(destination, desiredTarget);
    const legacyTarget = path.join(destination, name);
    const legacyDesired = path.relative(destination, path.join(root, LEGACY_FRAMEWORK_DIR, 'skills', name));
    try {
      if (
        lstatSync(legacyTarget).isSymbolicLink()
        && (
          (migration.legacyFrameworkOwned && readlinkSync(legacyTarget) === legacyDesired)
          || path.resolve(path.dirname(legacyTarget), readlinkSync(legacyTarget)) === path.join(PLUGIN_ROOT, 'skills', name)
        )
      ) unlinkSync(legacyTarget);
    } catch { /* missing or foreign legacy skill */ }
    let existing = null;
    try { existing = lstatSync(target); } catch { /* missing */ }
    if (existing) {
      // A link through the pre-rename .riff-codex name still reaches this skill; leave tracked links alone.
      if (existing.isSymbolicLink() && pointsTo(target, path.join(PLUGIN_ROOT, 'skills', name))) continue;
      preserved.push(path.relative(root, target));
      continue;
    }
    symlinkSync(desired, target);
  }
  removeRetiredSkillLinks(destination, new Set(readFileNames(source)));
  return preserved;
}

// Skills merged into others leave links RIFF created; foreign entries are never touched.
export function removeRetiredSkillLinks(destination, current) {
  for (const entry of readdirSync(destination)) {
    if (!entry.startsWith('riff-codex-') || current.has(entry.slice('riff-codex-'.length))) continue;
    const link = path.join(destination, entry);
    try {
      if (lstatSync(link).isSymbolicLink() && /(?:^|\/)\.riff-(?:cli|codex)\/skills\/[^/]+$/.test(readlinkSync(link))) unlinkSync(link);
    } catch { /* vanished entry */ }
  }
}

export function pointsTo(link, expected) {
  try { return realpathSync(link) === realpathSync(expected); } catch { return false; }
}

export function readFileNames(directory) {
  return readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
}
