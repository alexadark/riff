// `riff relink`: moves a project to the numbered copy and the name riff. It plans every change first (links,
// the state folder name, skill links, hook identifiers, marketplace path, Git hook wrappers, Git excludes), prints
// the plan, and applies it only with --apply, after a backup and never while a phase is active. It renames the
// state folder of the old name but never writes inside it. Each host integration adds its own part of the plan.
import { copyFileSync, existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, renameSync, symlinkSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { now, riffVersion, run } from '../core/cli.mjs';
import { lockHeld } from '../core/lock.mjs';
import { ensureDir, FRAMEWORK_DIR, pathExists, readJson, STATE_DIR, stateDirFor, writeJson } from '../core/paths.mjs';
import { chainedHook, GIT_HOOK_NAMES, gitHooksDir, gitHookWrapper, isRiffGitHook, writeGitHook } from './git-hooks.mjs';
import { excludeLocalState, missingExcludes } from './links.mjs';
import { OLD_FRAMEWORK_DIR, OLD_STATE_DIR } from './migrate.mjs';
import { ensureVersion, isInstalledCopy, riffHome, versionDir, versionOf } from './versions.mjs';

const HOSTS = new URL('../hosts/install/', import.meta.url);

// Why a project can't switch now, or null: a phase or a wave is active, or another command holds the state lock.
export function activeWork(root) {
  const dir = path.join(root, stateDirFor(root));
  const state = readJson(path.join(dir, 'state.json'), false);
  const active = state?.phases?.find((phase) => phase.status === 'active');
  if (active || state?.activeWave) return `phase ${active?.id ?? state.activeWave.phase ?? 'wave'} is active`;
  if (lockHeld(path.join(dir, 'write.lock'))) return 'another RIFF command holds the state lock';
  return null;
}

function linkTarget(file) {
  try { return lstatSync(file).isSymbolicLink() ? readlinkSync(file) : null; } catch { return null; }
}

// A project of this framework, under its current or its old names. The original framework's .riff and
// .riff-state are foreign: a project that has only those is left untouched.
export function isRiffProject(root) {
  return [STATE_DIR, OLD_STATE_DIR, FRAMEWORK_DIR, OLD_FRAMEWORK_DIR].some((name) => pathExists(path.join(root, name)));
}

async function hostActions(root, context) {
  const actions = [];
  for (const file of readdirSync(HOSTS).filter((name) => name.endsWith('.mjs')).sort()) {
    const host = await import(new URL(file, HOSTS));
    if (host.relinkActions) actions.push(...host.relinkActions(root, context));
  }
  return actions;
}

export async function relinkPlan(root) {
  const stateDir = stateDirFor(root);
  const config = readJson(path.join(root, stateDir, 'config.json'), false);
  const framework = path.join(root, FRAMEWORK_DIR);
  const current = linkTarget(framework);
  if (pathExists(framework) && current === null) throw new Error(`${FRAMEWORK_DIR} is not a link; preserving it`);
  // The version the project runs: the installed copy its link resolves to, else the one its configuration
  // records, else the copy that runs this command.
  const installed = current !== null && isInstalledCopy(path.resolve(root, current)) ? versionOf(path.resolve(root, current)) : null;
  const version = installed ?? config?.riff?.version ?? riffVersion();
  const frameworkRoot = versionDir(version);
  const actions = [];
  const add = (kind, name, from, to, apply) => actions.push({ kind, path: name, from, to, apply });

  if (stateDir === OLD_STATE_DIR) {
    if (pathExists(path.join(root, STATE_DIR))) throw new Error(`${STATE_DIR} already exists beside ${OLD_STATE_DIR}/; preserving both`);
    add('folder name', `${OLD_STATE_DIR}/`, `${OLD_STATE_DIR}/`, `${STATE_DIR}/`, () => renameSync(path.join(root, OLD_STATE_DIR), path.join(root, STATE_DIR)));
  }
  const oldStateLink = linkTarget(path.join(root, OLD_STATE_DIR));
  if (oldStateLink !== null && path.resolve(root, oldStateLink) === path.join(root, STATE_DIR)) {
    add('link', OLD_STATE_DIR, oldStateLink, '(removed)', () => unlinkSync(path.join(root, OLD_STATE_DIR)));
  }
  if (installed === null) {
    add('link', FRAMEWORK_DIR, current ?? '(missing)', `${frameworkRoot}${existsSync(frameworkRoot) ? '' : ' (installed on apply)'}`, () => {
      const temporary = `${framework}.tmp-${process.pid}`;
      symlinkSync(ensureVersion(version), temporary);
      renameSync(temporary, framework);
    });
  }
  const oldFramework = linkTarget(path.join(root, OLD_FRAMEWORK_DIR));
  if (oldFramework !== null) add('link', OLD_FRAMEWORK_DIR, oldFramework, '(removed)', () => unlinkSync(path.join(root, OLD_FRAMEWORK_DIR)));

  actions.push(...await hostActions(root, { frameworkRoot }));

  for (const name of GIT_HOOK_NAMES) {
    const hook = path.join(gitHooksDir(root), name);
    if (!existsSync(hook) || lstatSync(hook).isSymbolicLink()) continue;
    const text = readFileSync(hook, 'utf8');
    if (!isRiffGitHook(text)) continue;
    let prior = chainedHook(text);
    const oldPrefix = `${path.join(root, OLD_STATE_DIR)}${path.sep}`;
    if (typeof prior === 'string' && prior.startsWith(oldPrefix)) prior = path.join(root, STATE_DIR, prior.slice(oldPrefix.length));
    const wrapper = gitHookWrapper(name, prior, FRAMEWORK_DIR, frameworkRoot);
    if (wrapper !== text) add('git hook', path.relative(root, hook), 'wrapper of the old name or path', `wrapper calling ${FRAMEWORK_DIR}/bin/riff.mjs`, () => writeGitHook(hook, wrapper));
  }
  const excludes = missingExcludes(root, STATE_DIR).missing.filter((line) => ![OLD_STATE_DIR, OLD_FRAMEWORK_DIR].includes(line));
  if (excludes.length) add('git exclude', path.relative(root, missingExcludes(root).file), '', `adds ${excludes.join(', ')}`, () => excludeLocalState(root, STATE_DIR));
  return { root, version, frameworkRoot, actions, busy: activeWork(root) };
}

// Files a plan rewrites and links it changes, copied with a manifest under <riff home>/backups/relink/.
function backup(plan) {
  const dir = path.join(riffHome(), 'backups', 'relink', `${now().replace(/[:.]/g, '-')}-${path.basename(plan.root)}`);
  ensureDir(dir);
  const links = {};
  for (const action of plan.actions) {
    const file = path.resolve(plan.root, action.path.replace(/\/$/, ''));
    const target = linkTarget(file);
    if (target !== null) links[action.path] = target;
    else if (existsSync(file) && lstatSync(file).isFile()) {
      const copy = path.join(dir, 'files', path.relative(plan.root, file));
      ensureDir(copy, true);
      copyFileSync(file, copy);
    }
  }
  writeJson(path.join(dir, 'manifest.json'), { version: 1, root: plan.root, at: now(), links, actions: plan.actions.map(({ apply: _apply, ...action }) => action) });
  return dir;
}

export function applyPlan(plan) {
  if (plan.busy) throw new Error(`${plan.busy}; relink once it is finished`);
  if (!plan.actions.length) return null;
  const dir = backup(plan);
  for (const action of plan.actions) action.apply?.();
  return dir;
}

export function formatPlan(plan) {
  if (!plan.actions.length) return [`${plan.root}: nothing to change (RIFF ${plan.version})`];
  const width = Math.max(...plan.actions.map((action) => action.kind.length));
  return [`${plan.root}: ${plan.actions.length} change(s) to RIFF ${plan.version}`, ...plan.actions.map((action) => `  ${action.kind.padEnd(width)}  ${action.path}: ${action.from ? `${action.from} -> ` : ''}${action.to}`)];
}

// The owner's machine steps, printed and never run: each path and address is read from this machine.
export function machineSteps(pluginRoot) {
  let checkout = null;
  try { checkout = path.dirname(run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: pluginRoot })); } catch { /* an installed copy has no Git */ }
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  const renamed = checkout ? path.join(path.dirname(checkout), 'riff') : null;
  const target = renamed ? quote(renamed) : '<parent folder>/riff';
  const original = renamed && renamed !== checkout && existsSync(renamed) ? renamed : null;
  const remotes = [];
  try {
    for (const line of run('git', ['remote', '-v'], { cwd: checkout }).split('\n')) {
      const [name, url, kind] = line.split(/\s+/);
      if (kind === '(fetch)') remotes.push({ name, url });
    }
  } catch { /* no checkout or no remote */ }
  // The hosted repository is the first remote on a hosting service, read as owner/name.
  const hosted = remotes.map(({ url }) => url.match(/^(?:https?:\/\/|git@)[^/:]+[:/]([^/:]+)\/([^/]+?)(?:\.git)?$/)).find(Boolean);
  const lines = [
    '# Steps on this machine, to run by hand once every project is relinked. RIFF prints them and runs none.',
    '# 1. Rename the folder of the original framework, which would otherwise hold the name riff.',
    original ? `mv ${quote(original)} ${quote(`${original}-original`)}` : 'mv <original framework folder> <original framework folder>-original',
    '#    Its projects link to it by path through .riff: point those links at the new folder name.',
    '# 2. Rename this checkout.',
    `mv ${checkout ? quote(checkout) : '<RIFF checkout>'} ${target}`,
    '# 3. Rename the hosted repository.',
    `gh repo rename riff --repo ${hosted ? `${hosted[1]}/${hosted[2]}` : '<owner>/<repository>'}`,
    '# 4. Update the remotes of this checkout, then of every other clone the same way.',
  ];
  if (!hosted) lines.push(`git -C ${target} remote set-url origin <new repository address>`);
  for (const { name, url } of remotes) {
    if (hosted && url.endsWith(`${hosted[1]}/${hosted[2]}${url.endsWith('.git') ? '.git' : ''}`)) lines.push(`git -C ${target} remote set-url ${name} ${url.replace(new RegExp(`${hosted[2]}(\\.git)?$`), 'riff$1')}`);
    else lines.push(`#    Remote ${name} (${url}) is not the hosted repository: rename that clone's folder where it lives, then update this address.`);
  }
  lines.push(`# Then register the plugin marketplace of each host at an installed version, such as ${path.join(riffHome(), 'versions', riffVersion())}.`);
  return lines;
}
