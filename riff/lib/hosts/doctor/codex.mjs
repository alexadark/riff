import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { PLUGIN_ROOT, readJson, writeJson } from '../../core/paths.mjs';
import { managedHookPolicy } from '../../managed-hooks.mjs';
import { HOOK_ID, hooksHash } from '../hooks/codex.mjs';
import { pointsTo, readFileNames } from '../install/codex.mjs';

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
    const count = Object.values(hooks.hooks ?? {}).flat().flatMap((group) => group.hooks ?? []).filter((hook) => String(hook.command ?? '').includes(HOOK_ID)).length;
    const systemPolicy = managedHookPolicy(root, PLUGIN_ROOT);
    if (!systemPolicy && count < 6) throw new Error(`only ${count}/6 RIFF hook groups found`);
    if (systemPolicy && count) add('warn', 'Codex hooks', 'system policy and duplicate project hooks; run resync');
    else add('ok', 'Codex hooks', systemPolicy ? '6 hooks configured by system policy; project duplicates removed' : `${count} managed groups installed`);
  } catch (error) { add('error', 'Codex hooks', error.message); }
}

function hookFeature({ root, add }) {
  const codexHome = process.env.CODEX_HOME ? path.resolve(process.env.CODEX_HOME) : path.join(homedir(), '.codex');
  const disabledAt = [path.join(root, '.codex', 'config.toml'), path.join(codexHome, 'config.toml')].find(configDisablesHooks);
  if (disabledAt && !managedHookPolicy(root, PLUGIN_ROOT)) add('error', 'hook feature', `disabled in ${disabledAt}`); else add('ok', 'hook feature', managedHookPolicy(root, PLUGIN_ROOT) ? 'enabled by system requirements' : 'not disabled in project or user config');
}

function hookApproval({ root, files, recordApproval, config, hooks, add }) {
  if (config && hooks && managedHookPolicy(root, PLUGIN_ROOT)) {
    add('ok', 'hook approval', 'trusted by system policy on next configuration load; no user approval marker needed');
  } else if (config && hooks) {
    const currentHash = hooksHash(hooks);
    if (recordApproval) { config.hooks ??= {}; config.hooks.approvedHash = currentHash; writeJson(files.config, config); }
    if (config.hooks?.approvedHash === currentHash) add('ok', 'hook approval', 'recorded for the current hook hash');
    else add('warn', 'hook approval', 'pending or changed; review with /hooks, then run riff doctor --record-hooks-approved');
  }
}

function skillLinks({ root, add }) {
  for (const name of readFileNames(path.join(PLUGIN_ROOT, 'skills'))) {
    const target = path.join(root, '.agents', 'skills', `riff-codex-${name}`);
    let valid = false;
    try { valid = lstatSync(target).isSymbolicLink() && pointsTo(target, path.join(PLUGIN_ROOT, 'skills', name)); } catch { /* missing */ }
    if (!valid) add('warn', `skill ${name}`, 'project symlink missing or preserved because a foreign entry owns the path');
  }
}

// Codex host checks, placed among the other doctor checks by their order.
export const checks = [
  { order: 50, check: codexHooks },
  { order: 70, check: hookFeature },
  { order: 80, check: hookApproval },
  { order: 100, check: skillLinks },
];
