// Numbered installs: `riff install`, the .riff-cli link that init and resync write, `riff use`, the doctor lines,
// and a project still linked to a working checkout. Every run sets HOME and the RIFF home to temporary folders,
// and the real RIFF home of the user running the tests must be the same before and after.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { REPOSITORY, writeJson } from './helpers/cli.mjs';

const roots = [];
const REAL_HOME = path.join(homedir(), '.riff');
const VERSION = readFileSync(path.join(REPOSITORY, 'riff', 'bin', 'riff.mjs'), 'utf8').match(/^const VERSION = '([^']+)';$/m)[1];

function listing(dir) {
  if (!existsSync(dir)) return 'absent';
  return readdirSync(dir, { recursive: true }).sort().map((name) => `${name} ${statSync(path.join(dir, name)).mtimeMs}`).join('\n');
}
const realHomeBefore = listing(REAL_HOME);

test.after(() => {
  roots.forEach((root) => rmSync(root, { recursive: true, force: true }));
  assert.equal(listing(REAL_HOME), realHomeBefore, 'the tests changed the real RIFF home');
});

function temporary(prefix) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  roots.push(root);
  return root;
}

// A working checkout of RIFF that a test may edit: riff/, the package manifest and the package RIFF imports.
function checkout(version = VERSION) {
  const dir = temporary('riff-checkout-');
  cpSync(path.join(REPOSITORY, 'riff'), path.join(dir, 'riff'), { recursive: true, filter: (source) => !source.includes(`${path.sep}node_modules`) });
  cpSync(path.join(REPOSITORY, 'package.json'), path.join(dir, 'package.json'));
  cpSync(path.join(REPOSITORY, 'node_modules', 'yaml'), path.join(dir, 'node_modules', 'yaml'), { recursive: true });
  if (version !== VERSION) edit(dir, 'riff/bin/riff.mjs', `const VERSION = '${VERSION}';`, `const VERSION = '${version}';`);
  return dir;
}

function edit(dir, file, from, to) {
  const target = path.join(dir, file);
  const text = readFileSync(target, 'utf8');
  assert.ok(text.includes(from), `${file} holds ${from}`);
  writeFileSync(target, text.replace(from, to));
}

// HOME is always a temporary folder; the RIFF home is the variable when given, else HOME/.riff.
function machine({ variable = true } = {}) {
  const home = temporary('riff-home-');
  const env = { ...process.env, HOME: home, CODEX_HOME: path.join(home, '.codex'), RIFF_IDEAS_FILE: path.join(home, 'ideas.ndjson') };
  delete env.RIFF_HOME;
  if (variable) env.RIFF_HOME = path.join(home, 'riff-home');
  assert.notEqual(env.HOME, homedir(), 'a test must never resolve the real home');
  return { home, env, riffHome: env.RIFF_HOME ?? path.join(home, '.riff') };
}

function riff(env, cli, cwd, ...args) {
  return spawnSync(process.execPath, [path.join(cli, 'riff', 'bin', 'riff.mjs'), ...args], { cwd, env, encoding: 'utf8' });
}

function ok(result) {
  assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
  return result.stdout;
}

function project() {
  const root = temporary('riff-project-');
  execFileSync('git', ['init', '-q'], { cwd: root });
  return root;
}

function sessionStart(env, root) {
  return spawnSync(process.execPath, [path.join(root, '.riff-cli', 'bin', 'riff.mjs'), 'hook', 'session-start'], { cwd: root, env, encoding: 'utf8', input: '{"source":"startup"}' });
}

test('riff install copies the framework into <riff home>/versions/<version>, is idempotent and never overwrites a different copy', () => {
  const source = checkout();
  const { env, riffHome } = machine({ variable: false });
  assert.equal(riffHome, path.join(env.HOME, '.riff'), 'without the variable the home is ~/.riff');
  const installed = path.join(riffHome, 'versions', VERSION);

  assert.match(ok(riff(env, source, source, 'install')), new RegExp(`Installed RIFF ${VERSION.replaceAll('.', '\\.')} in ${installed}`));
  assert.equal(readFileSync(path.join(installed, 'bin', 'riff.mjs'), 'utf8'), readFileSync(path.join(source, 'riff', 'bin', 'riff.mjs'), 'utf8'));
  assert.equal(existsSync(path.join(installed, 'node_modules', 'yaml', 'package.json')), true, 'the copy carries the package it imports');
  const before = listing(installed);

  assert.match(ok(riff(env, source, source, 'install')), /already installed/);
  assert.equal(listing(installed), before);

  edit(source, 'riff/lib/commands/help.mjs', 'Loop stop kinds', 'Edited stop kinds');
  const refused = riff(env, source, source, 'install');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /already installed .* with different content/);
  assert.equal(listing(installed), before, 'a refused install leaves the version untouched');

  const other = machine();
  ok(riff(other.env, source, source, 'install'));
  assert.equal(existsSync(path.join(other.env.RIFF_HOME, 'versions', VERSION, 'bin', 'riff.mjs')), true, 'RIFF_HOME moves the home');
});

test('the dashboard lockfile that starting the dashboard writes into an installed version keeps it the same version', () => {
  const source = checkout();
  const { env, riffHome } = machine();
  ok(riff(env, source, source, 'install'));
  const installed = path.join(riffHome, 'versions', VERSION);
  // What `bun install` leaves in the installed copy when the dashboard starts the first time.
  writeFileSync(path.join(installed, 'dashboard', 'bun.lock'), '{ "lockfileVersion": 1 }\n');
  assert.match(ok(riff(env, source, source, 'install')), /already installed/);
});

test('init and resync link .riff-cli to an installed version and doctor names the version in use and newer ones', () => {
  const source = checkout();
  const { env, riffHome } = machine();
  const root = project();
  ok(riff(env, source, root, 'init', '--project-root', root, '--non-interactive'));
  const installed = path.join(riffHome, 'versions', VERSION);
  assert.equal(readlinkSync(path.join(root, '.riff-cli')), installed, 'init installs the running version and links to it, never to the checkout');
  ok(riff(env, source, root, 'resync'));
  assert.equal(readlinkSync(path.join(root, '.riff-cli')), installed);
  assert.equal(realpathSync(path.join(root, '.agents', 'skills', 'riff-wave')), path.join(installed, 'skills', 'wave'));

  let doctor = ok(riff(env, source, root, 'doctor'));
  assert.match(doctor, new RegExp(`OK {4}framework: \\.riff-cli -> RIFF ${VERSION.replaceAll('.', '\\.')} installed in `));
  assert.match(doctor, /OK {4}RIFF versions: .*no newer version installed/);

  const newer = checkout('9.0.0');
  ok(riff(env, newer, newer, 'install'));
  doctor = ok(riff(env, source, root, 'doctor'));
  assert.match(doctor, new RegExp(`RIFF versions: in use ${VERSION.replaceAll('.', '\\.')}; newer installed: 9\\.0\\.0`));
  assert.equal(readlinkSync(path.join(root, '.riff-cli')), installed, 'a newer version is never picked up silently');
});

test('riff use switches a project explicitly, records it and is refused while a phase is active', () => {
  const source = checkout();
  const { env, riffHome } = machine();
  const root = project();
  ok(riff(env, source, root, 'init', '--project-root', root, '--non-interactive'));
  const newer = checkout('9.0.0');
  ok(riff(env, newer, newer, 'install'));

  const missing = riff(env, source, root, 'use', '9.9.9');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /9\.9\.9 is not installed/);

  ok(riff(env, source, root, 'use', '9.0.0'));
  assert.equal(readlinkSync(path.join(root, '.riff-cli')), path.join(riffHome, 'versions', '9.0.0'));
  const config = JSON.parse(readFileSync(path.join(root, '.riff-data', 'config.json'), 'utf8'));
  assert.equal(config.riff.version, '9.0.0');
  assert.match(ok(riff(env, source, root, '--version')), /^9\.0\.0$/m, 'the riff command runs the version of the project');
  ok(riff(env, source, root, 'resync'));
  assert.equal(readlinkSync(path.join(root, '.riff-cli')), path.join(riffHome, 'versions', '9.0.0'), 'resync keeps the recorded version');

  const state = JSON.parse(readFileSync(path.join(root, '.riff-data', 'state.json'), 'utf8'));
  state.phases = [{ id: 'running', title: 'Running', status: 'active', depends_on: [] }];
  state.activeWave = { phase: 'running' };
  writeJson(path.join(root, '.riff-data', 'state.json'), state);
  const refused = riff(env, source, root, 'use', VERSION);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /phase running is active/);
  assert.equal(readlinkSync(path.join(root, '.riff-cli')), path.join(riffHome, 'versions', '9.0.0'));
});

test('after a file of the working checkout is edited, the output of a linked project is unchanged', () => {
  const source = checkout();
  const { env } = machine();
  const root = project();
  ok(riff(env, source, root, 'init', '--project-root', root, '--non-interactive'));
  const outputs = () => [ok(riff(env, source, root, '--help')), ok(riff(env, source, root, 'status')), ok(sessionStart(env, root))];
  const before = outputs();

  edit(source, 'riff/lib/commands/help.mjs', 'Loop stop kinds', 'Edited stop kinds');
  edit(source, 'riff/lib/hooks/session-start.mjs', 'read project taste.md', 'read the edited taste file');
  edit(source, 'riff/lib/commands/status.mjs', 'export const main', 'process.stdout.write("edited status\\n");\nexport const main');
  assert.match(ok(riff(env, source, source, '--help')), /Edited stop kinds/, 'the edit shows outside the project');

  assert.deepEqual(outputs(), before);

  // A checkout file broken in the middle of an edit doesn't stop the project either: nothing of the checkout is
  // loaded before the command is handed to the project's copy.
  writeFileSync(path.join(source, 'riff/lib/core/state.mjs'), 'export const broken = ;\n');
  assert.notEqual(riff(env, source, source, 'status').status, 0, 'the broken file shows outside the project');
  assert.deepEqual(outputs(), before);
});

test('an explicit --project-root runs the copy the target links to, and a target without a link keeps the caller resolution', () => {
  const source = checkout();
  const newer = checkout('9.0.0');
  const { env, riffHome } = machine();
  const managedVersion = (root) => JSON.parse(readFileSync(path.join(root, '.riff-data', 'config.json'), 'utf8')).managed.version;
  const caller = project();
  const target = project();
  ok(riff(env, source, caller, 'init', '--project-root', caller, '--non-interactive'));
  ok(riff(env, source, target, 'init', '--project-root', target, '--non-interactive'));
  ok(riff(env, newer, newer, 'install'));
  ok(riff(env, source, caller, 'use', '9.0.0'));

  // Called from a project on another version, then from that version's own checkout.
  for (const [cli, cwd] of [[source, caller], [newer, newer]]) {
    ok(riff(env, cli, cwd, 'resync', '--project-root', target));
    assert.equal(managedVersion(target), VERSION, `resync of the target called from ${cwd === caller ? 'another project' : 'another checkout'} runs the target's copy`);
  }
  assert.equal(readlinkSync(path.join(target, '.riff-cli')), path.join(riffHome, 'versions', VERSION));

  const fresh = project();
  ok(riff(env, source, caller, 'init', '--project-root', fresh, '--non-interactive'));
  assert.equal(readlinkSync(path.join(fresh, '.riff-cli')), path.join(riffHome, 'versions', '9.0.0'), 'a target without a link is set up by the copy the caller resolves to, as before');
});

test('a missing framework link is recreated at the recorded version, and at another one never while a phase is active', () => {
  const source = checkout();
  const newer = checkout('9.0.0');
  const { env, riffHome } = machine();
  ok(riff(env, newer, newer, 'install'));
  const config = (root) => path.join(root, '.riff-data', 'config.json');
  const link = (root) => path.join(root, '.riff-cli');
  const phase = (root, active) => {
    const state = JSON.parse(readFileSync(path.join(root, '.riff-data', 'state.json'), 'utf8'));
    writeJson(path.join(root, '.riff-data', 'state.json'), { ...state, phases: active ? [{ id: 'running', title: 'Running', status: 'active', depends_on: [] }] : [], activeWave: active ? { phase: 'running' } : null });
  };

  // init records the version it links to; resync from a newer checkout recreates the link there, even mid-phase.
  const recorded = project();
  ok(riff(env, source, recorded, 'init', '--project-root', recorded, '--non-interactive'));
  assert.equal(JSON.parse(readFileSync(config(recorded), 'utf8')).riff.version, VERSION, 'init records the version it links to');
  phase(recorded, true);
  rmSync(link(recorded));
  ok(riff(env, newer, recorded, 'resync'));
  assert.equal(readlinkSync(link(recorded)), path.join(riffHome, 'versions', VERSION));

  // A configuration that records no version: refused at another version while a phase is active, as before otherwise.
  const unrecorded = project();
  ok(riff(env, source, unrecorded, 'init', '--project-root', unrecorded, '--non-interactive'));
  const { riff: _recorded, ...older } = JSON.parse(readFileSync(config(unrecorded), 'utf8'));
  writeJson(config(unrecorded), older);
  phase(unrecorded, true);
  rmSync(link(unrecorded));
  const refused = riff(env, newer, unrecorded, 'resync');
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, new RegExp(`phase running is active.*RIFF ${VERSION.replaceAll('.', '\\.')}.*RIFF 9\\.0\\.0.*riff use`, 's'));
  assert.equal(existsSync(link(unrecorded)), false, 'a refused recovery creates no link');
  phase(unrecorded, false);
  ok(riff(env, newer, unrecorded, 'resync'));
  assert.equal(readlinkSync(link(unrecorded)), path.join(riffHome, 'versions', '9.0.0'));
});

test('install, use and relink print their usage for an option or argument they do not take, and change nothing', () => {
  const source = checkout();
  const { env, riffHome } = machine();
  const refused = (cwd, args, usage) => {
    const result = riff(env, source, cwd, ...args);
    assert.equal(result.status, 1, `riff ${args.join(' ')}: ${result.stdout}`);
    assert.match(result.stderr, usage, `riff ${args.join(' ')}`);
  };
  for (const args of [['install', '--help'], ['install', '-h'], ['install', VERSION]]) refused(source, args, /usage: riff install\b/);
  assert.equal(existsSync(riffHome), false, 'a refused install writes nothing');

  const root = project();
  ok(riff(env, source, root, 'init', '--project-root', root, '--non-interactive'));
  const link = path.join(root, '.riff-cli');
  const before = readlinkSync(link);
  refused(root, ['use', VERSION, '--help'], /usage: riff use VERSION/);
  assert.equal(readlinkSync(link), before);
  rmSync(link);
  refused(root, ['relink', root, '--apply', '--help'], /usage: riff relink/);
  assert.equal(existsSync(link), false, 'a refused relink changes nothing');
});

test('relink run from another version plans for the version the project already links to', () => {
  const { env, riffHome } = machine();
  const root = project();
  ok(riff(env, checkout(), root, 'init', '--project-root', root, '--non-interactive'));
  const plan = ok(riff(env, checkout('9.0.0'), root, 'relink', root, '--dry-run'));
  assert.doesNotMatch(plan, /9\.0\.0/);
  assert.equal(existsSync(path.join(riffHome, 'versions', '9.0.0')), false);
});

test('a project linked to a working checkout with the old names and no installed version keeps working', () => {
  const source = checkout();
  const { env, riffHome } = machine();
  const root = project();
  ok(riff(env, source, root, 'init', '--project-root', root, '--non-interactive'));
  // Rebuild the shape of a checkout that ran RIFF from its own folder before numbered installs.
  const framework = path.join(source, 'riff');
  const installed = readlinkSync(path.join(root, '.riff-cli'));
  rmSync(path.join(root, '.riff-cli'));
  symlinkSync(framework, path.join(root, '.riff-cli'));
  symlinkSync(framework, path.join(root, '.riff-codex'));
  const skills = path.join(root, '.agents', 'skills');
  for (const name of readdirSync(skills)) {
    rmSync(path.join(skills, name));
    symlinkSync(`../../.riff-codex/skills/${name.slice('riff-'.length)}`, path.join(skills, `riff-codex-${name.slice('riff-'.length)}`));
  }
  for (const file of ['.codex/hooks.json', '.claude/settings.local.json']) {
    const text = readFileSync(path.join(root, file), 'utf8').replaceAll('riff-managed-hook:', 'riff-codex-hook:').replaceAll(installed, framework).replaceAll('.riff-cli/bin', '.riff-codex/bin');
    writeFileSync(path.join(root, file), text);
  }
  rmSync(riffHome, { recursive: true, force: true });

  for (const file of ['.codex/hooks.json', '.claude/settings.local.json']) {
    const config = JSON.parse(readFileSync(path.join(root, file), 'utf8'));
    const command = config.hooks.SessionStart[0].hooks[0].command;
    assert.match(command, /riff-codex-hook:session-start/);
    const hook = spawnSync('/bin/sh', ['-c', command], { cwd: root, env, encoding: 'utf8', input: '{"source":"startup"}' });
    assert.equal(hook.status, 0, hook.stderr);
    assert.match(JSON.parse(hook.stdout).hookSpecificOutput.additionalContext, /RIFF/);
  }
  assert.match(ok(sessionStart(env, root)), /RIFF/);
  ok(riff(env, source, root, 'status'));
  assert.equal(existsSync(path.join(skills, 'riff-codex-wave', 'SKILL.md')), true, 'the old skill links still resolve');
  const doctor = riff(env, source, root, 'doctor').stdout;
  assert.match(doctor, /WARN {2}framework: \.riff-cli -> .* a working checkout/);
  assert.match(doctor, /Codex hooks: 6 managed groups/);
  assert.doesNotMatch(doctor, /ERROR.*(hooks|skill|framework)/);
  assert.equal(existsSync(riffHome), false, 'nothing installs or relinks the project behind its back');
  assert.equal(readlinkSync(path.join(root, '.riff-cli')), framework);
});

test('the package, the plugin manifests and the CLI announce one version', () => {
  const pkg = JSON.parse(readFileSync(path.join(REPOSITORY, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'riff');
  assert.equal(pkg.version, VERSION, 'the installed copy is numbered with the version of package.json');
  assert.deepEqual(Object.keys(pkg.bin), ['riff']);
});

