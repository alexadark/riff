import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AGENT_EXTENSION, AGENTS_DIR } from '../riff/lib/hosts/agents/codex.mjs';
import { agentLink } from '../riff/lib/hosts/install/codex.mjs';
import { baseState, cleanup, CLI, fixture, lifecycleFixture, PLUGIN_ROOT, roots, runCli, runCliFailure, writeJson } from './helpers/cli.mjs';

test.after(cleanup);

// Rebuild the layout a project had before the rename: .riff-codex linked to a working checkout, the
// .riff-codex-state directory, riff-codex-* skill links and the old hook identifiers and Git hook marker.
function preRenameProject(phases = []) {
  const root = fixture();
  runCli(root, 'init', '--project-root', root, '--non-interactive');
  rmSync(path.join(root, '.riff-cli'));
  symlinkSync(PLUGIN_ROOT, path.join(root, '.riff-codex'));
  renameSync(path.join(root, '.riff-data'), path.join(root, '.riff-codex-state'));
  for (const file of ['.codex/hooks.json', '.claude/settings.local.json', '.git/hooks/pre-commit', '.git/hooks/commit-msg', '.riff-codex-state/config.json']) {
    const text = readFileSync(path.join(root, file), 'utf8').replaceAll('.riff-cli/', '.riff-codex/').replaceAll('.riff-data/', '.riff-codex-state/')
      .replaceAll('riff-managed-hook:', 'riff-codex-hook:').replaceAll('# RIFF managed Git hook', '# RIFF Codex managed wrapper');
    writeFileSync(path.join(root, file), text);
  }
  const skills = path.join(root, '.agents', 'skills');
  for (const name of readdirSync(skills)) {
    rmSync(path.join(skills, name));
    symlinkSync(`../../.riff-codex/skills/${name.slice('riff-'.length)}`, path.join(skills, `riff-codex-${name.slice('riff-'.length)}`));
  }
  writeJson(path.join(root, '.riff-codex-state', 'state.json'), baseState(phases));
  return root;
}

const installedRoot = (root) => realpathSync(path.join(root, '.riff-cli'));

test('installs beside foreign Claude RIFF paths without changing shared artifacts', () => {
  const root = fixture();
  mkdirSync(path.join(root, 'claude-riff'));
  writeFileSync(path.join(root, 'claude-riff', 'sentinel'), 'foreign framework\n');
  symlinkSync('claude-riff', path.join(root, '.riff'));
  const foreignConfig = { version: 1, managed: { cli: '.riff/riff', pluginRoot: '/foreign/claude-riff' }, unknown: 'untouched' };
  writeJson(path.join(root, '.riff-state', 'config.json'), foreignConfig);
  writeFileSync(path.join(root, '.riff-state', 'sentinel'), 'foreign state\n');
  const project = '# Shared project\n\nOwned by both runtimes.\n';
  const roadmap = '# Claude layout\nname: Shared\nphase-alpha:\n  title: First\n  status: todo\n  custom: keep-me\n';
  writeFileSync(path.join(root, 'PROJECT.md'), project);
  writeFileSync(path.join(root, 'ROADMAP.yaml'), roadmap);

  runCli(root, 'init', '--project-root', root, '--non-interactive');

  assert.equal(lstatSync(path.join(root, '.riff')).isSymbolicLink(), true);
  assert.equal(readlinkSync(path.join(root, '.riff')), 'claude-riff');
  assert.equal(readFileSync(path.join(root, '.riff-state', 'sentinel'), 'utf8'), 'foreign state\n');
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, '.riff-state', 'config.json'), 'utf8')), foreignConfig);
  assert.equal(readFileSync(path.join(root, 'PROJECT.md'), 'utf8'), project);
  assert.equal(readFileSync(path.join(root, 'ROADMAP.yaml'), 'utf8'), roadmap);
  assert.equal(lstatSync(path.join(root, '.riff-cli')).isSymbolicLink(), true);
  assert.equal(existsSync(path.join(root, '.riff-data', 'state.json')), true);
  assert.equal(existsSync(path.join(root, '.agents', 'skills', 'riff-wave')), true);
  assert.equal(JSON.parse(readFileSync(path.join(root, '.riff-data', 'config.json'), 'utf8')).preferences.autonomy, 'loop');
  assert.match(runCli(root, 'doctor'), /0 error\(s\)/);
});

test('migrates an owned legacy Codex install without losing active state or evidence', () => {
  const root = fixture();
  symlinkSync(PLUGIN_ROOT, path.join(root, '.riff'));
  const approvedHash = 'approved-legacy-hooks';
  const config = {
    version: 1,
    language: 'fr',
    hooks: { approvedHash },
    managed: { cli: '.riff/bin/riff.mjs', pluginRoot: PLUGIN_ROOT, hooksHash: approvedHash },
    unknown: { preserve: true },
  };
  const phase = { id: 'phase-active', title: 'Active', outcome: 'Keep moving', demo: '', priority: 'P1', depends_on: [], blocking_edges: [], risks: [], sensitive: false, status: 'active', commit: null, attempts: 0, reason: null };
  const state = { ...baseState([phase]), activeWave: { phase: phase.id, startedAt: '2026-01-01T00:00:00.000Z', checkpointAt: '2026-01-01T00:01:00.000Z' } };
  writeJson(path.join(root, '.riff-state', 'config.json'), config);
  writeJson(path.join(root, '.riff-state', 'state.json'), state);
  writeFileSync(path.join(root, '.riff-state', 'events.ndjson'), '{"type":"before-migration"}\n');
  writeJson(path.join(root, '.riff-state', 'receipts', 'phase-active-functional.json'), { status: 'pass', candidate: 'tree', unknown: true });

  const previous = path.join(root, '.riff-state', 'git-hooks', 'pre-commit.foreign.previous');
  mkdirSync(path.dirname(previous), { recursive: true });
  writeFileSync(previous, '#!/bin/sh\nexit 0\n');
  chmodSync(previous, 0o755);
  const hooksDir = path.join(root, '.git', 'hooks');
  writeFileSync(path.join(hooksDir, 'pre-commit'), `#!/bin/sh\n# RIFF managed wrapper\nRIFF_PREVIOUS=${JSON.stringify(previous)}\n/usr/bin/env node "$(git rev-parse --show-toplevel)/.riff/bin/riff.mjs" hook git-pre-commit\n`);
  writeFileSync(path.join(hooksDir, 'commit-msg'), '#!/bin/sh\n# RIFF managed wrapper\nRIFF_PREVIOUS=""\n/usr/bin/env node "$(git rev-parse --show-toplevel)/.riff/bin/riff.mjs" hook git-commit-msg "$@"\n');

  runCli(root, 'init', '--project-root', root, '--non-interactive');

  assert.equal(existsSync(path.join(root, '.riff')), false);
  assert.equal(existsSync(path.join(root, '.riff-state')), false);
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, '.riff-data', 'state.json'), 'utf8')), state);
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, '.riff-data', 'receipts', 'phase-active-functional.json'), 'utf8')), { status: 'pass', candidate: 'tree', unknown: true });
  assert.match(readFileSync(path.join(root, '.riff-data', 'events.ndjson'), 'utf8'), /^\{"type":"before-migration"\}\n/);
  const migratedConfig = JSON.parse(readFileSync(path.join(root, '.riff-data', 'config.json'), 'utf8'));
  assert.deepEqual(migratedConfig.unknown, config.unknown);
  assert.equal(migratedConfig.hooks.approvedHash, migratedConfig.managed.hooksHash);
  assert.match(readFileSync(path.join(hooksDir, 'pre-commit'), 'utf8'), /\.riff-data\/git-hooks\/pre-commit\.foreign\.previous/);
});

test('resync moves pre-rename state to .riff-data with a backup and keeps the old names until relink', () => {
  const root = preRenameProject();
  const before = readFileSync(path.join(root, '.riff-codex-state', 'state.json'), 'utf8');
  assert.match(runCli(root, 'status'), /Verify coexistence/);
  assert.match(runCli(root, 'doctor'), /pre-rename/);

  assert.match(runCli(root, 'resync'), /\.riff-codex-state -> \.riff-data \(backup in \.riff-data\/backups\/riff-codex-state-/);

  assert.equal(lstatSync(path.join(root, '.riff-data')).isDirectory(), true);
  assert.equal(readlinkSync(path.join(root, '.riff-codex-state')), '.riff-data');
  assert.match(installedRoot(root), /\/versions\/\d+\.\d+\.\d+$/, 'the new link points at an installed version');
  assert.equal(realpathSync(path.join(root, '.riff-codex')), PLUGIN_ROOT, 'the old link is left for riff relink');
  const [backup] = readdirSync(path.join(root, '.riff-data', 'backups'));
  assert.equal(readFileSync(path.join(root, '.riff-data', 'backups', backup, 'state.json'), 'utf8'), before);
  assert.equal(existsSync(path.join(root, '.riff-data', 'backups', backup, 'codex-hooks.json')), true);
  assert.match(readFileSync(path.join(root, '.codex', 'hooks.json'), 'utf8'), /\.riff-cli\/bin\/riff\.mjs/);
  assert.doesNotMatch(readFileSync(path.join(root, '.codex', 'hooks.json'), 'utf8'), /\.riff-codex\/bin/);
  assert.match(readFileSync(path.join(root, '.git', 'hooks', 'pre-commit'), 'utf8'), /\.riff-cli\/bin\/riff\.mjs/);
  assert.equal(readlinkSync(path.join(root, '.agents', 'skills', 'riff-codex-wave')), '../../.riff-codex/skills/wave');
  assert.equal(existsSync(path.join(root, '.agents', 'skills', 'riff-wave')), false, 'no skill shows up twice before relink');
  assert.doesNotMatch(readFileSync(path.join(root, '.codex', 'hooks.json'), 'utf8'), /riff-codex-hook:/, 'hook identifiers are replaced, so none runs twice');
  const doctor = runCli(root, 'doctor');
  assert.doesNotMatch(doctor, /pre-rename/);
  assert.match(doctor, /skill wave: linked under the old name; run riff relink/);
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).includes('.riff-'), false);
});

test('resync keeps pre-rename state in place while a phase is active', () => {
  const phase = { id: 'running', title: 'Running', outcome: 'Keep going', demo: '', priority: 'P1', depends_on: [], blocking_edges: [], risks: [], sensitive: false, status: 'active', commit: null, attempts: 0, reason: null };
  const root = preRenameProject([phase]);

  assert.match(runCli(root, 'resync'), /Kept \.riff-codex-state\/ for now: phase running is active/);

  assert.equal(lstatSync(path.join(root, '.riff-codex-state')).isDirectory(), true);
  assert.equal(existsSync(path.join(root, '.riff-data')), false);
  assert.match(installedRoot(root), /\/versions\/\d+\.\d+\.\d+$/, 'skills name .riff-cli even before the state moves');
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).includes('.riff-cli'), false);
  assert.match(readFileSync(path.join(root, '.codex', 'hooks.json'), 'utf8'), /\.riff-codex\/bin\/riff\.mjs/);
  assert.match(runCli(root, 'status'), /0\/1 phases completed/);
});

test('reinstallation is idempotent and keeps foreign Codex and Git hooks chained', () => {
  const root = fixture();
  writeJson(path.join(root, '.codex', 'hooks.json'), {
    description: 'foreign hooks',
    hooks: {
      SessionStart: [{ hooks: [{ type: 'command', command: 'node /foreign/.riff/bin/riff.mjs hook --id riff-hook:claude' }] }],
      PreToolUse: [{ hooks: [{ type: 'command', command: 'printf foreign' }] }],
    },
  });
  const foreignHook = path.join(root, '.git', 'hooks', 'pre-commit');
  writeFileSync(foreignHook, '#!/bin/sh\n# RIFF managed wrapper\n# foreign command: /.riff/bin/riff.mjs\nprintf chained > .foreign-hook-ran\n');
  chmodSync(foreignHook, 0o755);

  runCli(root, 'init', '--project-root', root, '--non-interactive');
  runCli(root, 'doctor', '--record-hooks-approved');
  runCli(root, 'resync');
  const firstWrapper = readFileSync(foreignHook, 'utf8');
  const firstHooks = readFileSync(path.join(root, '.codex', 'hooks.json'), 'utf8');
  const firstApproval = JSON.parse(readFileSync(path.join(root, '.riff-data', 'config.json'), 'utf8')).hooks.approvedHash;
  runCli(root, 'resync');

  const hooks = JSON.parse(readFileSync(path.join(root, '.codex', 'hooks.json'), 'utf8'));
  const commands = Object.values(hooks.hooks).flat().flatMap((group) => group.hooks ?? []).map((hook) => hook.command);
  assert.equal(commands.filter((command) => command.includes('riff-managed-hook:')).length, 6);
  assert.equal(commands.includes('node /foreign/.riff/bin/riff.mjs hook --id riff-hook:claude'), true);
  assert.equal(commands.includes('printf foreign'), true);
  assert.equal(readFileSync(foreignHook, 'utf8'), firstWrapper);
  assert.equal(readFileSync(path.join(root, '.codex', 'hooks.json'), 'utf8'), firstHooks);
  assert.equal(JSON.parse(readFileSync(path.join(root, '.riff-data', 'config.json'), 'utf8')).hooks.approvedHash, firstApproval);
  assert.equal(readdirSync(path.join(root, '.riff-data', 'git-hooks')).filter((name) => name.startsWith('pre-commit.')).length, 1);
  execFileSync(foreignHook, { cwd: root });
  assert.equal(readFileSync(path.join(root, '.foreign-hook-ran'), 'utf8'), 'chained');
});

test('installation preflight protects shared directories and preserves linked hook sources', () => {
  const container = fixture();
  const outside = path.join(container, 'shared');
  mkdirSync(outside);
  for (const mode of ['absolute', 'relative', 'directory-link', 'dangling']) {
    const root = path.join(container, mode);
    mkdirSync(root); execFileSync('git', ['init', '-q'], { cwd: root });
    if (mode === 'absolute' || mode === 'relative') execFileSync('git', ['config', 'core.hooksPath', mode === 'absolute' ? outside : '../shared'], { cwd: root });
    if (mode === 'directory-link') { symlinkSync(outside, path.join(root, 'hooks')); execFileSync('git', ['config', 'core.hooksPath', 'hooks'], { cwd: root }); }
    if (mode === 'dangling') symlinkSync(path.join(outside, 'missing'), path.join(root, '.git/hooks/pre-commit'));
    assert.match(runCliFailure(root, 'init', '--project-root', root, '--non-interactive'), /outside|symlink|regular file/);
    assert.equal(existsSync(path.join(root, '.riff-cli')), false, 'preflight must precede installation writes');
  }
  const root = path.join(container, 'linked'); mkdirSync(root); execFileSync('git', ['init', '-q'], { cwd: root });
  const foreign = path.join(outside, 'foreign.sh');
  const bytes = '#!/bin/sh\nprintf chained > .foreign-ran\n';
  writeFileSync(foreign, bytes); chmodSync(foreign, 0o755);
  symlinkSync(foreign, path.join(root, '.git/hooks/pre-commit'));
  runCli(root, 'init', '--project-root', root, '--non-interactive');
  assert.equal(readFileSync(foreign, 'utf8'), bytes);
  assert.equal(lstatSync(path.join(root, '.git/hooks/pre-commit')).isSymbolicLink(), false);
  execFileSync(path.join(root, '.git/hooks/pre-commit'), { cwd: root });
  assert.equal(readFileSync(path.join(root, '.foreign-ran'), 'utf8'), 'chained');
});

test('init refuses to write RIFF wrappers into a tracked core.hooksPath folder', () => {
  const root = fixture();
  mkdirSync(path.join(root, '.githooks'));
  writeFileSync(path.join(root, '.githooks', 'pre-commit'), '#!/bin/sh\nexit 0\n');
  execFileSync('git', ['add', '.githooks/pre-commit'], { cwd: root });
  execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: root });
  assert.match(runCliFailure(root, 'init', '--project-root', root, '--non-interactive'), /\.githooks \(core\.hooksPath\) is tracked by Git/);
  assert.equal(readFileSync(path.join(root, '.githooks', 'pre-commit'), 'utf8'), '#!/bin/sh\nexit 0\n', 'the tracked hook is untouched');
});

test('resync removes links to retired RIFF skills and keeps foreign entries', () => {
  const root = lifecycleFixture();
  const skills = path.join(root, '.agents', 'skills');
  symlinkSync('../../.riff-codex/skills/map', path.join(skills, 'riff-codex-map'));
  symlinkSync('../../.riff-cli/skills/incident', path.join(skills, 'riff-incident'));
  symlinkSync('../../elsewhere/custom', path.join(skills, 'riff-custom'));
  runCli(root, 'resync');
  const entries = readdirSync(skills);
  assert.equal(entries.includes('riff-codex-map'), false);
  assert.equal(entries.includes('riff-incident'), false);
  assert.equal(entries.includes('riff-custom'), true);
  assert.equal(realpathSync(path.join(skills, 'riff-debug')), path.join(installedRoot(root), 'skills', 'debug'));
});

// A host opens an agent file without following a link at its final path, so the agents are reached through one
// folder link and each file is a regular file there. Resync moves the per-file links of earlier versions.
test('worker agent files are regular files behind one folder link after init and resync, foreign entries kept', () => {
  const files = readdirSync(AGENTS_DIR).filter((file) => file.endsWith(AGENT_EXTENSION)).sort();
  const source = path.relative(PLUGIN_ROOT, AGENTS_DIR);
  const expectLinked = (root) => {
    for (const file of files) assert.ok(lstatSync(path.join(root, agentLink(file))).isFile(), `${agentLink(file)} is a regular file at its final path`);
    const link = path.join(root, path.dirname(agentLink(files[0])));
    assert.equal(realpathSync(link), path.join(installedRoot(root), source));
    assert.deepEqual(readdirSync(path.dirname(link)).filter((entry) => entry.startsWith('riff-')), [], 'no per-file agent link is left');
  };

  const fresh = fixture();
  runCli(fresh, 'init', '--project-root', fresh, '--non-interactive');
  expectLinked(fresh);

  // The layout of earlier versions: one link per agent file beside a foreign file and a foreign link.
  const old = fixture();
  runCli(old, 'init', '--project-root', old, '--non-interactive');
  const link = path.join(old, path.dirname(agentLink(files[0])));
  const folder = path.dirname(link);
  rmSync(link, { force: true });
  for (const file of files) symlinkSync(`../../.riff-cli/${source}/${file}`, path.join(folder, `riff-${file}`));
  writeFileSync(path.join(folder, `team${AGENT_EXTENSION}`), 'name = "team"\n');
  symlinkSync(`../../elsewhere/custom${AGENT_EXTENSION}`, path.join(folder, `riff-custom${AGENT_EXTENSION}`));
  runCli(old, 'resync');
  assert.equal(readFileSync(path.join(folder, `team${AGENT_EXTENSION}`), 'utf8'), 'name = "team"\n');
  assert.equal(readlinkSync(path.join(folder, `riff-custom${AGENT_EXTENSION}`)), `../../elsewhere/custom${AGENT_EXTENSION}`);
  rmSync(path.join(folder, `riff-custom${AGENT_EXTENSION}`));
  expectLinked(old);

  // A foreign entry at the name of the folder link is preserved and reported.
  rmSync(link);
  mkdirSync(link);
  writeFileSync(path.join(link, 'note'), 'mine\n');
  runCli(old, 'resync');
  assert.equal(readFileSync(path.join(link, 'note'), 'utf8'), 'mine\n');
  assert.ok(JSON.parse(readFileSync(path.join(old, '.riff-data', 'config.json'), 'utf8')).managed.preservedSkills.includes(path.relative(old, link)));
});

test('init creates the Git repository for an empty or new folder and needs --git-init for a non-empty one', () => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'riff-test-')));
  roots.push(base);
  mkdirSync(path.join(base, '.home'));
  const idea = path.join(base, 'idea');
  assert.match(runCli(base, 'init', '--project-root', idea, '--non-interactive'), /Created a Git repository/);
  assert.equal(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: idea, encoding: 'utf8' }).trim(), idea);
  assert.match(runCli(base, 'init', '--project-root', idea, '--non-interactive'), /initialized/);
  const notes = path.join(base, 'notes');
  mkdirSync(notes);
  writeFileSync(path.join(notes, 'idea.md'), 'An idea\n');
  assert.match(runCliFailure(base, 'init', '--project-root', notes, '--non-interactive'), /--git-init/);
  assert.equal(existsSync(path.join(notes, '.git')), false);
  assert.match(runCli(base, 'init', '--project-root', notes, '--non-interactive', '--git-init'), /Created a Git repository/);
});

test('init installs Claude Code settings locally, preserves user choices and stays idempotent', () => {
  const root = fixture();
  const settingsFile = path.join(root, '.claude', 'settings.local.json');
  mkdirSync(path.dirname(settingsFile));
  const userHook = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] };
  writeJson(settingsFile, { permissions: { allow: ['Bash(npm test)'] }, autoCompactWindow: 250000, enabledPlugins: { 'riff-cockpit@riff': false }, hooks: { PreToolUse: [userHook] } });
  runCli(root, 'init', '--project-root', root, '--non-interactive');
  runCli(root, 'resync');
  const settings = JSON.parse(readFileSync(settingsFile, 'utf8'));
  assert.deepEqual(settings.permissions, { allow: ['Bash(npm test)'] });
  assert.equal(settings.autoCompactWindow, 250000, 'a lower user window is kept');
  assert.deepEqual(settings.enabledPlugins, { 'riff@riff': true }, 'resync drops the retired cockpit plugin');
  assert.deepEqual(settings.hooks.PreToolUse[0], userHook);
  const managed = Object.values(settings.hooks).flat().flatMap((group) => group.hooks).filter((hook) => hook.command.includes('riff-managed-hook:'));
  assert.equal(managed.length, 6, 'resync does not duplicate managed hooks');
  assert.ok(managed.every((hook) => hook.command.includes('.riff-cli/bin/riff.mjs') && !('additionalContextLimit' in hook)));
  assert.match(settings.hooks.PreToolUse.at(-1).matcher, /MultiEdit\|NotebookEdit/);
  assert.match(readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8'), /^\.claude\/settings\.local\.json$/m);
  const doctor = () => spawnSync(process.execPath, [CLI, 'doctor'], { cwd: root, encoding: 'utf8', env: { ...process.env, HOME: path.join(root, '.home'), CLAUDE_CODE_AUTO_COMPACT_WINDOW: '' } }).stdout;
  assert.match(doctor(), /OK {4}Claude Code hooks: 6 managed groups/);
  assert.match(doctor(), /OK {4}Claude Code compaction: 250000/);
  assert.match(doctor(), /WARN {2}Claude Code plugin: marketplace riff not registered; once per machine run: claude plugin marketplace add /);
  assert.deepEqual(settings.extraKnownMarketplaces, { riff: { source: { source: 'directory', path: installedRoot(root) } } }, 'the marketplace points at the installed copy');
  writeJson(path.join(root, '.home', '.claude', 'plugins', 'known_marketplaces.json'), { riff: { source: { source: 'directory', path: installedRoot(root) }, installLocation: installedRoot(root) } });
  assert.match(doctor(), /OK {4}Claude Code plugin: marketplace riff/);
  writeJson(settingsFile, { ...settings, autoCompactWindow: 900000 });
  assert.match(doctor(), /WARN {2}Claude Code compaction: 900000/);
  runCli(root, 'resync');
  assert.equal(JSON.parse(readFileSync(settingsFile, 'utf8')).autoCompactWindow, 300000, 'resync lowers a window above the RIFF window');
  const fresh = fixture();
  runCli(fresh, 'init', '--project-root', fresh, '--non-interactive');
  assert.equal(JSON.parse(readFileSync(path.join(fresh, '.claude', 'settings.local.json'), 'utf8')).autoCompactWindow, 300000);
});

test('resync refuses a pre-rename state link to another checkout instead of creating empty state', () => {
  const owner = preRenameProject();
  const root = fixture();
  symlinkSync(path.join(owner, '.riff-codex-state'), path.join(root, '.riff-codex-state'));

  assert.match(runCliFailure(root, 'resync'), /\.riff-codex-state links to .*another checkout.*not supported/);

  assert.equal(existsSync(path.join(root, '.riff-data')), false);
  assert.equal(lstatSync(path.join(root, '.riff-codex-state')).isSymbolicLink(), true);
  assert.match(runCliFailure(root, 'init', '--project-root', root, '--non-interactive'), /not supported/);
  assert.equal(existsSync(path.join(root, '.riff-data')), false);
});
