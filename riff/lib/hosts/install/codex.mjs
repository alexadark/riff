import { existsSync, lstatSync, readdirSync, readlinkSync, realpathSync, symlinkSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { ensureDir, FRAMEWORK_DIR, frameworkDirFor, frameworkTarget, LEGACY_FRAMEWORK_DIR, pathExists, PLUGIN_ROOT, readJson, writeJson } from '../../core/paths.mjs';
import { OLD_SKILL_PREFIX } from '../../install/migrate.mjs';
import { managedHookPolicy } from '../../managed-hooks.mjs';
import { hookAction, mergeHooks } from '../hooks/codex.mjs';
import { AGENT_EXTENSION } from '../agents/codex.mjs';

export const SKILL_PREFIX = 'riff-';
export const AGENTS_FOLDER = path.join('.codex', 'agents');

// The project's .codex/hooks.json: RIFF's entries merged beside foreign ones, or left out when a system policy runs them.
export function writeCodexHooks(root, files, migration) {
  const existingHooks = readJson(files.hooks, false);
  const projectCli = `$(git rev-parse --show-toplevel)/${frameworkDirFor(root)}/bin/riff.mjs`;
  const systemPolicy = managedHookPolicy(root, frameworkTarget(root) ?? PLUGIN_ROOT);
  const merged = mergeHooks(existingHooks, projectCli, migration.legacyFrameworkOwned || migration.migratedState, Boolean(systemPolicy));
  writeJson(files.hooks, merged);
  return { merged, systemPolicy };
}

// A RIFF skill link: a link into the skills folder of a framework link, under this name or the old one.
const skillLinkTarget = /(?:^|\/)\.riff-[a-z]+\/skills\/([^/]+)$/;

export function skillOfLink(entry, link) {
  const prefix = [OLD_SKILL_PREFIX, SKILL_PREFIX].find((candidate) => entry.startsWith(candidate));
  if (!prefix) return null;
  try { return lstatSync(link).isSymbolicLink() && readlinkSync(link).match(skillLinkTarget)?.[1] === entry.slice(prefix.length) ? { prefix, name: entry.slice(prefix.length) } : null; }
  catch { return null; }
}

// Thin pointers: each skill is a link through the project's framework link, never a copy. A project whose
// links still carry the old name keeps them until `riff relink`, so no skill shows up twice.
export function exposeSkills(root, migration) {
  const framework = frameworkTarget(root) ?? PLUGIN_ROOT;
  const source = path.join(framework, 'skills');
  const destination = path.join(root, '.agents', 'skills');
  ensureDir(destination);
  const preserved = [];
  for (const name of readFileNames(source)) {
    const target = path.join(destination, `${SKILL_PREFIX}${name}`);
    const desired = path.relative(destination, path.join(root, frameworkDirFor(root), 'skills', name));
    const legacyTarget = path.join(destination, name);
    const legacyDesired = path.relative(destination, path.join(root, LEGACY_FRAMEWORK_DIR, 'skills', name));
    try {
      if (
        lstatSync(legacyTarget).isSymbolicLink()
        && (
          (migration.legacyFrameworkOwned && readlinkSync(legacyTarget) === legacyDesired)
          || path.resolve(path.dirname(legacyTarget), readlinkSync(legacyTarget)) === path.join(framework, 'skills', name)
        )
      ) unlinkSync(legacyTarget);
    } catch { /* missing or foreign legacy skill */ }
    const old = path.join(destination, `${OLD_SKILL_PREFIX}${name}`);
    if (skillOfLink(`${OLD_SKILL_PREFIX}${name}`, old) && !existsSync(target)) continue;
    let existing = null;
    try { existing = lstatSync(target); } catch { /* missing */ }
    if (existing) {
      if (existing.isSymbolicLink() && pointsTo(target, path.join(framework, 'skills', name))) continue;
      preserved.push(path.relative(root, target));
      continue;
    }
    symlinkSync(desired, target);
  }
  removeRetiredSkillLinks(destination, new Set(readFileNames(source)));
  linkAgents(root, framework);
  return preserved;
}

// Skills merged into others leave links RIFF created; foreign entries are never touched.
export function removeRetiredSkillLinks(destination, current) {
  for (const entry of readdirSync(destination)) {
    const skill = skillOfLink(entry, path.join(destination, entry));
    if (skill && !current.has(skill.name)) unlinkSync(path.join(destination, entry));
  }
}

// The generated agent files of this host, linked through the framework link like the skills.
function linkAgents(root, framework) {
  const source = path.join(framework, 'agents', 'codex');
  if (!existsSync(source)) return;
  const destination = path.join(root, AGENTS_FOLDER);
  ensureDir(destination);
  const files = readdirSync(source).filter((file) => file.endsWith(AGENT_EXTENSION));
  for (const file of files) {
    const target = path.join(destination, `${SKILL_PREFIX}${file}`);
    if (pathExists(target)) continue;
    symlinkSync(path.relative(destination, path.join(root, frameworkDirFor(root), 'agents', 'codex', file)), target);
  }
}

// This host's part of a relink plan: its hook file, and its skill links renamed and reached through .riff-cli.
export function relinkActions(root, { frameworkRoot }) {
  const actions = [];
  const file = path.join(root, '.codex', 'hooks.json');
  if (existsSync(file)) {
    const existing = readJson(file);
    const next = mergeHooks(structuredClone(existing), `$(git rev-parse --show-toplevel)/${FRAMEWORK_DIR}/bin/riff.mjs`, false, Boolean(managedHookPolicy(root, frameworkRoot)));
    if (JSON.stringify(next) !== JSON.stringify(existing)) actions.push({ ...hookAction(path.relative(root, file), existing, next), apply: () => writeJson(file, next) });
  }
  const skills = path.join(root, '.agents', 'skills');
  for (const entry of existsSync(skills) ? readdirSync(skills).sort() : []) {
    const link = path.join(skills, entry);
    const skill = skillOfLink(entry, link);
    if (!skill) continue;
    const desired = path.relative(skills, path.join(root, FRAMEWORK_DIR, 'skills', skill.name));
    if (skill.prefix === SKILL_PREFIX && readlinkSync(link) === desired) continue;
    const target = path.join(skills, `${SKILL_PREFIX}${skill.name}`);
    actions.push({
      kind: 'skill link', path: path.relative(root, link), from: `${entry} -> ${readlinkSync(link)}`, to: `${SKILL_PREFIX}${skill.name} -> ${desired}`,
      apply: () => { unlinkSync(link); if (!pathExists(target)) symlinkSync(desired, target); },
    });
  }
  return actions;
}

export function pointsTo(link, expected) {
  try { return realpathSync(link) === realpathSync(expected); } catch { return false; }
}

export function readFileNames(directory) {
  return readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
}
