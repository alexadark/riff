// `riff relink` on copies of three project layouts: the current one (a checkout link with the compatibility
// links of the old name), the one from before the first rename (.riff-codex and .riff-codex-state), and a
// project of the original framework (.riff and .riff-state), which it leaves untouched. Then the machine steps.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { profileFor, WORKER_ROLES } from '../riff/lib/routing.mjs';
import { baseState, cleanup, CLI, fixture, PLUGIN_ROOT, REPOSITORY, roots, writeJson } from './helpers/cli.mjs';
import { hostIntegrations } from './helpers/hosts.mjs';

test.after(cleanup);

const VERSION = readFileSync(path.join(PLUGIN_ROOT, 'bin', 'riff.mjs'), 'utf8').match(/^const VERSION = '([^']+)';$/m)[1];
const SKILLS = readdirSync(path.join(PLUGIN_ROOT, 'skills')).filter((name) => existsSync(path.join(PLUGIN_ROOT, 'skills', name, 'SKILL.md'))).sort();
const OLD_ID = 'riff-codex-hook:';

// Host integrations that install worker agents into a project: the install module names the project's agent folder
// link (`AGENTS_LINK`) and the path of each generated agent file through it (`agentLink`), the agents module the
// generated folder. `files` are the agent files relink must reach, `workers` the agent file of every profile the
// routing can hand a worker on that host.
const AGENT_HOSTS = (await Promise.all(hostIntegrations().filter((host) => host.files.install && host.files.agents).map(async (host) => {
  const install = await import(pathToFileURL(host.files.install).href);
  const agents = await import(pathToFileURL(host.files.agents).href);
  if (!install.agentLink || !install.AGENTS_LINK) return null;
  const folder = path.relative(PLUGIN_ROOT, agents.AGENTS_DIR);
  const files = readdirSync(agents.AGENTS_DIR).filter((file) => file.endsWith(agents.AGENT_EXTENSION)).sort();
  const profiles = new Set(WORKER_ROLES.map((role) => profileFor(role, { routing: { host: host.name, roles: {} } })).filter(Boolean));
  const workers = [...profiles].map((profile) => `${profile.replaceAll('_', '-')}${agents.AGENT_EXTENSION}`);
  return { name: host.name, folderLink: install.AGENTS_LINK, link: install.agentLink, folder, files, workers, extension: agents.AGENT_EXTENSION };
}))).filter(Boolean);

function environment(root) {
  return { ...process.env, HOME: path.join(root, '.home'), CODEX_HOME: path.join(root, '.home', '.codex'), RIFF_IDEAS_FILE: path.join(root, '.home', 'ideas.ndjson'), RIFF_HOME: path.join(root, '.home', 'riff-home') };
}

function riff(cwd, env, ...args) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: 'utf8' });
}

// Turns a project that `riff init` just set up into the layout of an older installation that ran RIFF
// from a working checkout: every name the old code wrote, with no installed version left.
function olderLayout(root, { beforeFirstRename }) {
  const env = environment(root);
  execFileSync(process.execPath, [CLI, 'init', '--project-root', root, '--non-interactive'], { cwd: root, env, encoding: 'utf8' });
  const installed = readlinkSync(path.join(root, '.riff-cli'));
  const framework = beforeFirstRename ? '.riff-codex' : '.riff-cli';
  const checkout = path.relative(root, PLUGIN_ROOT);
  rmSync(path.join(root, '.riff-cli'));
  symlinkSync(checkout, path.join(root, '.riff-codex'));
  if (beforeFirstRename) renameSync(path.join(root, '.riff-data'), path.join(root, '.riff-codex-state'));
  else {
    symlinkSync(checkout, path.join(root, '.riff-cli'));
    symlinkSync('.riff-data', path.join(root, '.riff-codex-state'));
  }
  for (const file of ['.codex/hooks.json', '.claude/settings.local.json', '.git/hooks/pre-commit', '.git/hooks/commit-msg']) {
    let text = readFileSync(path.join(root, file), 'utf8').replaceAll(installed, PLUGIN_ROOT).replaceAll('riff-managed-hook:', OLD_ID)
      .replaceAll('# RIFF managed Git hook', '# RIFF Codex managed wrapper').replaceAll('RIFF_PREVIOUS', 'RIFF_CODEX_PREVIOUS');
    if (beforeFirstRename) text = text.replaceAll('.riff-cli/', '.riff-codex/');
    writeFileSync(path.join(root, file), text);
  }
  const settings = JSON.parse(readFileSync(path.join(root, '.claude/settings.local.json'), 'utf8'));
  delete settings.extraKnownMarketplaces;
  settings.permissions = { allow: ['Bash(npm test)'] };
  writeJson(path.join(root, '.claude/settings.local.json'), settings);
  const hooks = JSON.parse(readFileSync(path.join(root, '.codex/hooks.json'), 'utf8'));
  hooks.hooks.PreToolUse.unshift({ matcher: 'Bash', hooks: [{ type: 'command', command: 'printf foreign' }] });
  writeJson(path.join(root, '.codex/hooks.json'), hooks);
  const skills = path.join(root, '.agents', 'skills');
  for (const name of readdirSync(skills)) rmSync(path.join(skills, name));
  for (const name of SKILLS) symlinkSync(`../../${framework}/skills/${name}`, path.join(skills, `riff-codex-${name}`));
  rmSync(path.join(root, '.codex', 'agents'), { recursive: true });
  rmSync(env.RIFF_HOME, { recursive: true, force: true });
  return root;
}

// A project of the original framework: its own folder, state, skill links, hooks and Git wrapper.
function originalFrameworkProject() {
  const root = fixture();
  mkdirSync(path.join(root, 'original-framework', 'skills', 'wave'), { recursive: true });
  writeFileSync(path.join(root, 'original-framework', 'skills', 'wave', 'SKILL.md'), '# wave\n');
  symlinkSync('original-framework', path.join(root, '.riff'));
  writeJson(path.join(root, '.riff-state', 'config.json'), { version: 1, managed: { cli: '.riff/riff', pluginRoot: '/elsewhere/original' } });
  writeJson(path.join(root, '.riff-state', 'state.json'), { phases: [] });
  mkdirSync(path.join(root, '.agents', 'skills'), { recursive: true });
  symlinkSync('../../.riff/skills/wave', path.join(root, '.agents', 'skills', 'wave'));
  writeJson(path.join(root, '.codex', 'hooks.json'), { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'node "$(git rev-parse --show-toplevel)/.riff/bin/riff.mjs" hook session-start --id riff-hook:session-start' }] }] } });
  writeFileSync(path.join(root, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\n# RIFF managed wrapper\nRIFF_PREVIOUS=""\n/usr/bin/env node "$(git rev-parse --show-toplevel)/.riff/bin/riff.mjs" hook git-pre-commit\n');
  return root;
}

// Every entry of a project, its Git hooks and excludes included: a link by its target, a file by its content.
function snapshot(root) {
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    const relative = path.relative(root, file);
    if (relative === '.home' || (relative.startsWith('.git') && !relative.startsWith('.gitignore') && relative !== '.git' && !/^\.git\/(?:hooks|info)/.test(relative))) return [];
    if (entry.isSymbolicLink()) return [`${relative} -> ${readlinkSync(file)}`];
    if (entry.isDirectory()) return [`${relative}/`, ...walk(file)];
    return [`${relative} ${createHash('sha256').update(readFileSync(file)).digest('hex')}`];
  });
  return walk(root).sort();
}

function stateFiles(dir) {
  return snapshot(dir).filter((line) => !line.startsWith('write.lock'));
}

function managedCommands(file) {
  const config = JSON.parse(readFileSync(file, 'utf8'));
  return Object.values(config.hooks).flat().flatMap((group) => group.hooks).map((hook) => hook.command);
}

test('relink --dry-run lists every change on the current and the pre-rename layout and changes nothing', () => {
  const current = olderLayout(fixture(), { beforeFirstRename: false });
  const before = olderLayout(fixture(), { beforeFirstRename: true });
  const original = originalFrameworkProject();
  const snapshots = [current, before, original].map(snapshot);

  const result = riff(current, environment(current), 'relink', current, before, original, '--dry-run');
  assert.equal(result.status, 0, result.stderr);
  const [currentPlan, beforePlan] = result.stdout.split(/\n(?=\/)/);

  assert.match(currentPlan, new RegExp(`link +\\.riff-cli: \\.\\./[^ ]+/riff -> ${environment(current).RIFF_HOME}/versions/${VERSION.replaceAll('.', '\\.')} \\(installed on apply\\)`));
  assert.match(currentPlan, /link +\.riff-codex: [^ ]+ -> \(removed\)/);
  assert.match(currentPlan, /link +\.riff-codex-state: \.riff-data -> \(removed\)/);
  for (const name of SKILLS) assert.match(currentPlan, new RegExp(`skill link +\\.agents/skills/riff-codex-${name}: riff-codex-${name} -> \\.\\./\\.\\./\\.riff-cli/skills/${name} -> riff-${name} -> \\.\\./\\.\\./\\.riff-cli/skills/${name}`));
  assert.match(currentPlan, /hook identifier +\.codex\/hooks\.json: 6 hooks riff-codex-hook: through \.riff-cli -> 6 hooks riff-managed-hook: through \.riff-cli/);
  assert.match(currentPlan, /hook identifier +\.claude\/settings\.local\.json: 6 hooks riff-codex-hook: through \.riff-cli -> 6 hooks riff-managed-hook:/);
  assert.match(currentPlan, /marketplace path +\.claude\/settings\.local\.json: \(none\) -> .*\/versions\//);
  assert.match(currentPlan, /git hook +\.git\/hooks\/pre-commit: /);
  assert.match(currentPlan, /git hook +\.git\/hooks\/commit-msg: /);

  assert.match(beforePlan, /folder name +\.riff-codex-state\/: \.riff-codex-state\/ -> \.riff-data\//);
  assert.match(beforePlan, /link +\.riff-cli: \(missing\) -> /);
  assert.match(beforePlan, /link +\.riff-codex: [^ ]+ -> \(removed\)/);
  assert.match(beforePlan, /skill link +\.agents\/skills\/riff-codex-wave: riff-codex-wave -> \.\.\/\.\.\/\.riff-codex\/skills\/wave -> riff-wave -> \.\.\/\.\.\/\.riff-cli\/skills\/wave/);
  assert.match(beforePlan, /hook identifier +\.codex\/hooks\.json: 6 hooks riff-codex-hook: through \.riff-codex -> 6 hooks riff-managed-hook: through \.riff-cli/);
  assert.ok(AGENT_HOSTS.length > 0, 'at least one host integration installs worker agents');
  for (const host of AGENT_HOSTS) {
    for (const plan of [currentPlan, beforePlan]) {
      const target = path.relative(path.dirname(host.folderLink), path.join('.riff-cli', host.folder));
      assert.match(plan, new RegExp(`agent link +${escape(host.folderLink)}: \\(missing\\) -> ${escape(target)}$`, 'm'), `${host.name}: ${host.folderLink}`);
    }
  }

  assert.match(result.stdout, new RegExp(`${original}: no installation of this RIFF; left untouched`));
  assert.match(result.stdout, /Dry run: nothing was changed/);
  assert.deepEqual([current, before, original].map(snapshot), snapshots);
  assert.equal(existsSync(environment(current).RIFF_HOME), false, 'a dry run installs nothing');
});

test('relink --apply moves both layouts with a backup, never edits state content, is idempotent and leaves the original framework alone', () => {
  const current = olderLayout(fixture(), { beforeFirstRename: false });
  const before = olderLayout(fixture(), { beforeFirstRename: true });
  const original = originalFrameworkProject();
  const env = environment(current);
  const states = [stateFiles(path.join(current, '.riff-data')), stateFiles(path.join(before, '.riff-codex-state'))];
  const originalSnapshot = snapshot(original);
  // Per-file agent links of earlier versions, one to a file the version no longer has, beside a link and a file
  // RIFF doesn't manage.
  const planted = AGENT_HOSTS.map((host) => {
    const folder = path.join(current, path.dirname(host.folderLink));
    mkdirSync(folder, { recursive: true });
    const perFile = [`retired${host.extension}`, host.files[0]].map((file) => {
      const link = path.join(folder, `riff-${file}`);
      symlinkSync(path.relative(folder, path.join(current, '.riff-cli', host.folder, file)), link);
      return link;
    });
    const foreign = path.join(folder, `team-reviewer${host.extension}`);
    symlinkSync('../../tools/reviewer', foreign);
    const own = path.join(folder, `team${host.extension}`);
    writeFileSync(own, 'name = "team"\n');
    // A folder link of the pre-rename layout, through the old framework name, is retargeted.
    const renamed = path.join(before, host.folderLink);
    mkdirSync(path.dirname(renamed), { recursive: true });
    symlinkSync(path.relative(path.dirname(renamed), path.join(before, '.riff-codex', host.folder)), renamed);
    return { foreign, own, perFile };
  });

  const result = riff(current, env, 'relink', current, before, original, '--apply');
  assert.equal(result.status, 0, result.stderr);
  assert.equal((result.stdout.match(/done; backup in /g) ?? []).length, 2);
  const installed = path.join(env.RIFF_HOME, 'versions', VERSION);
  assert.deepEqual([stateFiles(path.join(current, '.riff-data')), stateFiles(path.join(before, '.riff-data'))], states, 'state content is never edited');
  assert.deepEqual(snapshot(original), originalSnapshot, 'the original framework project is untouched');

  for (const root of [current, before]) {
    assert.equal(readlinkSync(path.join(root, '.riff-cli')), installed);
    for (const old of ['.riff-codex', '.riff-codex-state']) assert.equal(existsSync(path.join(root, old)) || lstatSafe(path.join(root, old)), false, `${old} is gone`);
    assert.equal(lstatSync(path.join(root, '.riff-data')).isDirectory(), true);
    const skills = readdirSync(path.join(root, '.agents', 'skills')).sort();
    assert.deepEqual(skills, SKILLS.map((name) => `riff-${name}`).sort());
    for (const name of SKILLS) assert.equal(realpathSync(path.join(root, '.agents', 'skills', `riff-${name}`)), path.join(installed, 'skills', name));
    for (const host of AGENT_HOSTS) {
      assert.equal(readlinkSync(path.join(root, host.folderLink)), path.relative(path.dirname(host.folderLink), path.join('.riff-cli', host.folder)), `${host.name}: one folder link`);
      for (const file of host.files) {
        assert.equal(realpathSync(path.join(root, host.link(file))), path.join(installed, host.folder, file), `${host.name}: ${file}`);
        assert.ok(lstatSync(path.join(root, host.link(file))).isFile(), `${host.name}: ${file} is a regular file at its final path`);
      }
      assert.ok(host.workers.length > 0);
      for (const file of host.workers) assert.equal(realpathSafe(path.join(root, host.link(file))), path.join(installed, host.folder, file), `${host.name}: the agent of a routed profile, ${file}, is installed`);
    }
    for (const file of ['.codex/hooks.json', '.claude/settings.local.json']) {
      const commands = managedCommands(path.join(root, file));
      assert.equal(commands.filter((command) => command.includes('riff-managed-hook:')).length, 6, file);
      assert.equal(commands.filter((command) => command.includes(OLD_ID)).length, 0, `${file}: no hook runs twice`);
      assert.ok(commands.every((command) => !command.includes(PLUGIN_ROOT) && !command.includes('.riff-codex/')), `${file} no longer reaches the checkout`);
      const sessionStart = commands.find((command) => command.includes('session-start'));
      const hook = spawnSync('/bin/sh', ['-c', sessionStart], { cwd: root, env, encoding: 'utf8', input: '{"source":"startup"}' });
      assert.equal(hook.status, 0, hook.stderr);
      assert.match(JSON.parse(hook.stdout).hookSpecificOutput.additionalContext, /RIFF/);
    }
    assert.ok(managedCommands(path.join(root, '.codex/hooks.json')).includes('printf foreign'), 'foreign hooks are kept');
    const settings = JSON.parse(readFileSync(path.join(root, '.claude/settings.local.json'), 'utf8'));
    assert.deepEqual(settings.permissions, { allow: ['Bash(npm test)'] });
    assert.equal(settings.extraKnownMarketplaces.riff.source.path, installed);
    for (const name of ['pre-commit', 'commit-msg']) {
      const wrapper = readFileSync(path.join(root, '.git', 'hooks', name), 'utf8');
      assert.match(wrapper, /^# RIFF managed Git hook$/m);
      assert.ok(wrapper.includes(path.join(installed, 'bin', 'riff.mjs')) && !wrapper.includes(PLUGIN_ROOT));
    }
    assert.equal(riff(root, env, 'status').status, 0);
    assert.doesNotMatch(riff(root, env, 'doctor').stdout, /old name|old hook identifier|working checkout|pre-rename/);
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).includes('riff-'), false);
  }

  for (const { foreign, own, perFile } of planted) {
    assert.equal(readlinkSync(foreign), '../../tools/reviewer', 'a link RIFF does not manage survives');
    assert.equal(readFileSync(own, 'utf8'), 'name = "team"\n', 'a file RIFF does not manage survives');
    for (const link of perFile) assert.equal(lstatSafe(link), false, `the per-file agent link ${path.basename(link)} is removed`);
  }

  const backups = path.join(env.RIFF_HOME, 'backups', 'relink');
  const [first] = readdirSync(backups).sort();
  const manifest = JSON.parse(readFileSync(path.join(backups, first, 'manifest.json'), 'utf8'));
  assert.ok(manifest.actions.length > 10 && Object.keys(manifest.links).length > 10);
  assert.ok(existsSync(path.join(backups, first, 'files', '.codex', 'hooks.json')));

  const again = riff(current, env, 'relink', current, before, original, '--apply');
  assert.equal(again.status, 0, again.stderr);
  assert.equal((again.stdout.match(/nothing to change/g) ?? []).length, 2);
  assert.equal(readdirSync(backups).length, 2, 'a second run changes nothing and keeps no new backup');
});

test('relink --apply is refused while a phase is active and changes nothing', () => {
  const root = olderLayout(fixture(), { beforeFirstRename: true });
  const env = environment(root);
  writeJson(path.join(root, '.riff-codex-state', 'state.json'), { ...baseState([{ id: 'running', title: 'Running', status: 'active', depends_on: [] }]), activeWave: { phase: 'running' } });
  const before = snapshot(root);
  assert.match(riff(root, env, 'relink', '--dry-run').stdout, /--apply would be refused now: phase running is active/);
  const result = riff(root, env, 'relink', '--apply');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /phase running is active; relink once it is finished/);
  assert.deepEqual(snapshot(root), before);
});

test('relink --machine --dry-run prints the owner steps from paths read on this machine and runs nothing', () => {
  const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'riff-machine-')));
  roots.push(parent);
  const checkout = path.join(parent, 'old-name');
  cpSync(PLUGIN_ROOT, path.join(checkout, 'riff'), { recursive: true });
  cpSync(path.join(REPOSITORY, 'package.json'), path.join(checkout, 'package.json'));
  cpSync(path.join(REPOSITORY, 'node_modules', 'yaml'), path.join(checkout, 'node_modules', 'yaml'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: checkout });
  execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:owner/old-name.git'], { cwd: checkout });
  mkdirSync(path.join(parent, 'riff'));
  const before = snapshot(parent);

  const env = environment(parent);
  const cli = path.join(checkout, 'riff', 'bin', 'riff.mjs');
  const result = spawnSync(process.execPath, [cli, 'relink', '--machine', '--dry-run'], { cwd: parent, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const commands = result.stdout.split('\n').filter((line) => line && !line.startsWith('#'));
  assert.deepEqual(commands, [
    `mv '${path.join(parent, 'riff')}' '${path.join(parent, 'riff')}-original'`,
    `mv '${checkout}' '${path.join(parent, 'riff')}'`,
    'gh repo rename riff --repo owner/old-name',
    `git -C '${path.join(parent, 'riff')}' remote set-url origin git@github.com:owner/riff.git`,
  ]);
  assert.deepEqual(snapshot(parent), before, 'the steps are printed, never run');
  const refused = spawnSync(process.execPath, [cli, 'relink', '--machine', '--apply'], { cwd: parent, env, encoding: 'utf8' });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /only prints the steps/);
});

function realpathSafe(file) {
  try { return realpathSync(file); } catch { return null; }
}

function escape(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function lstatSafe(file) {
  try { lstatSync(file); return true; } catch { return false; }
}
