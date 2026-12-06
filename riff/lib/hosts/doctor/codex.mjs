import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { frameworkTarget, PLUGIN_ROOT, readJson, writeJson } from '../../core/paths.mjs';
import { OLD_SKILL_PREFIX } from '../../install/migrate.mjs';
import { managedHookPolicy } from '../../managed-hooks.mjs';
import { HOOK_ID, hooksHash, isManagedHook } from '../hooks/codex.mjs';
import { pointsTo, readFileNames, SKILL_PREFIX, skillOfLink } from '../install/codex.mjs';

const policy = (root) => managedHookPolicy(root, frameworkTarget(root) ?? PLUGIN_ROOT);

export function configDisablesHooks(file) {
  if (!existsSync(file)) return false;
  const text = readFileSync(file, 'utf8');
  const section = text.match(/\[features\]([\s\S]*?)(?=\n\[|$)/)?.[1] ?? '';
  return /^\s*(?:hooks|codex_hooks)\s*=\s*false\s*$/m.test(section);
}

function codexHooks(context) {
  const { root, files, add } = context;
  try {
    const hooks = context.hooks = readJson(files.hooks);
    const commands = Object.values(hooks.hooks ?? {}).flat().flatMap((group) => group.hooks ?? []).map((hook) => String(hook.command ?? '')).filter(isManagedHook);
    const count = commands.length;
    const systemPolicy = policy(root);
    if (!systemPolicy && count < 6) throw new Error(`only ${count}/6 RIFF hook groups found`);
    if (systemPolicy && count) add('warn', 'Codex hooks', 'system policy and duplicate project hooks; run resync');
    else if (commands.some((command) => !command.includes(HOOK_ID))) add('warn', 'Codex hooks', `${count} managed groups installed under the old hook identifier; run riff relink when no phase is active`);
    else add('ok', 'Codex hooks', systemPolicy ? '6 hooks configured by system policy; project duplicates removed' : `${count} managed groups installed`);
  } catch (error) { add('error', 'Codex hooks', error.message); }
}

function hookFeature({ root, add }) {
  const codexHome = process.env.CODEX_HOME ? path.resolve(process.env.CODEX_HOME) : path.join(homedir(), '.codex');
  const disabledAt = [path.join(root, '.codex', 'config.toml'), path.join(codexHome, 'config.toml')].find(configDisablesHooks);
  if (disabledAt && !policy(root)) add('error', 'hook feature', `disabled in ${disabledAt}`); else add('ok', 'hook feature', policy(root) ? 'enabled by system requirements' : 'not disabled in project or user config');
}

function hookApproval({ root, files, recordApproval, config, hooks, add }) {
  if (config && hooks && policy(root)) {
    add('ok', 'hook approval', 'trusted by system policy on next configuration load; no user approval marker needed');
  } else if (config && hooks) {
    const currentHash = hooksHash(hooks);
    if (recordApproval) { config.hooks ??= {}; config.hooks.approvedHash = currentHash; writeJson(files.config, config); }
    if (config.hooks?.approvedHash === currentHash) add('ok', 'hook approval', 'recorded for the current hook hash');
    else add('warn', 'hook approval', 'pending or changed; review with /hooks, then run riff doctor --record-hooks-approved');
  }
}

function skillLinks({ root, add }) {
  const framework = frameworkTarget(root) ?? PLUGIN_ROOT;
  for (const name of readFileNames(path.join(framework, 'skills'))) {
    const target = path.join(root, '.agents', 'skills', `${SKILL_PREFIX}${name}`);
    let valid = false;
    try { valid = lstatSync(target).isSymbolicLink() && pointsTo(target, path.join(framework, 'skills', name)); } catch { /* missing */ }
    if (valid) continue;
    const old = path.join(root, '.agents', 'skills', `${OLD_SKILL_PREFIX}${name}`);
    if (skillOfLink(`${OLD_SKILL_PREFIX}${name}`, old) && existsSync(path.join(old, 'SKILL.md'))) add('warn', `skill ${name}`, 'linked under the old name; run riff relink when no phase is active');
    else add('warn', `skill ${name}`, 'project symlink missing or preserved because a foreign entry owns the path');
  }
}

// Codex host checks, placed among the other doctor checks by their order.
export const checks = [
  { order: 50, check: codexHooks },
  { order: 70, check: hookFeature },
  { order: 80, check: hookApproval },
  { order: 100, check: skillLinks },
];
