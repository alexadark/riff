// Regression tests for the fixes of the 2026-12-12 audit: reviewer IDs whose model holds a colon, what an installed
// version leaves out, the post-edit hook stopping a phase on a blocking finding, the state lock, the Claude Code payload
// detection, and the untracked files riff finish --check refuses.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { lockHeld, withFileLock } from '../riff/lib/core/lock.mjs';
import { turnEnd as claudeTurnEnd } from '../riff/lib/hosts/hooks/claude.mjs';
import { turnEnd as codexTurnEnd } from '../riff/lib/hosts/hooks/codex.mjs';
import { activeWork } from '../riff/lib/install/relink.mjs';
import { shipped, SHIPPED_ENTRIES } from '../riff/lib/install/versions.mjs';
import { parseReviewerId, reviewRecordCommand } from '../riff/lib/review/run.mjs';
import { CLI, fixturePhase, invokeHook, lifecycleFixture, PLUGIN_ROOT, REPOSITORY, roadmapFixture, runCli } from './helpers/cli.mjs';

const scratch = [];
test.after(() => { while (scratch.length) rmSync(scratch.pop(), { recursive: true, force: true }); });
const temporary = (name) => { const dir = realpathSync(mkdtempSync(path.join(tmpdir(), `riff-audit-${name}-`))); scratch.push(dir); return dir; };

// ---------- Reviewer IDs ----------

test('a reviewer ID splits at the first colon and the last at sign, so a model holding a colon keeps it', () => {
  assert.deepEqual(parseReviewerId('claude:claude-opus-5-5@high'), { via: 'claude', model: 'claude-opus-5-5', label: 'high' });
  assert.deepEqual(parseReviewerId('opencode:deepseek-v4.1-flash:cloud@default'), { via: 'opencode', model: 'deepseek-v4.1-flash:cloud', label: 'default' });
  assert.deepEqual(parseReviewerId('command:org/model:tag@v2@medium'), { via: 'command', model: 'org/model:tag@v2', label: 'medium' });
  for (const invalid of ['', 'claude', ':model@high', 'claude:@high', 'claude:model@', 'claude:model']) assert.throws(() => parseReviewerId(invalid), /invalid reviewer id/, invalid);
});

test('the record command of a review names the whole model, colon included, and its effort', () => {
  const artifact = { status: 'pass', summary: "It's fine.", findings: [], reviewer: { id: 'opencode:deepseek-v4.1-flash:cloud@default' } };
  const command = reviewRecordCommand('functional', { phase: 'build' }, artifact, '.riff-data/reviews/f.json');
  assert.match(command, /--model 'opencode:deepseek-v4\.1-flash:cloud' --reasoning default$/);
  assert.match(command, /--summary 'It'\\''s fine\.'/);
  const security = reviewRecordCommand('security', { phase: 'build' }, { ...artifact, reviewer: { id: 'agy:gemini-4-neon-xhigh@xhigh' }, findings: [{ severity: 'LOW' }] }, 'f.json');
  assert.match(security, /--model 'agy:gemini-4-neon-xhigh' --reasoning xhigh --severity LOW$/);
});

// ---------- What an installed version holds ----------

test('an installed version leaves out orphan folders, the dashboard packages and the files they generate', () => {
  for (const entry of SHIPPED_ENTRIES) assert.equal(shipped(entry), true, entry);
  for (const manifest of ['.claude-plugin', '.codex-plugin']) assert.equal(shipped(path.join(manifest, 'plugin.json')), true, manifest);
  assert.equal(shipped(path.join('lib', 'review', 'run.mjs')), true);
  assert.equal(shipped(path.join('dashboard', 'server.ts')), true);
  assert.equal(shipped(path.join('node_modules', 'yaml', 'package.json')), true, 'the packages an installed copy carries');
  for (const orphan of ['hosts', path.join('hosts', 'claude-code', 'index.d.ts'), path.join('dashboard', 'node_modules'), path.join('dashboard', 'node_modules', 'hono', 'package.json'), path.join('dashboard', 'bun.lock'), path.join('lib', '.DS_Store'), 'notes.md']) {
    assert.equal(shipped(orphan), false, orphan);
  }
  // Every tracked top-level entry of riff/ ships: a new folder must be added to SHIPPED_ENTRIES.
  const tracked = execFileSync('git', ['ls-tree', '--name-only', 'HEAD', 'riff/'], { cwd: REPOSITORY, encoding: 'utf8' }).split('\n').filter(Boolean).map((entry) => path.basename(entry));
  for (const entry of tracked) assert.ok(shipped(entry), `riff/${entry} is tracked but does not ship`);
});

function sizeOf(dir) {
  return readdirSync(dir, { withFileTypes: true }).reduce((sum, entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) return sum;
    return sum + (entry.isDirectory() ? sizeOf(file) : statSync(file).size);
  }, 0);
}

test('riff install copies under 5 MB, without an orphan folder or the dashboard packages, and an orphan never changes the version', () => {
  const home = temporary('home');
  const orphan = path.join(PLUGIN_ROOT, 'hosts');
  const madeOrphan = !existsSync(orphan);
  if (madeOrphan) { mkdirSync(path.join(orphan, 'claude-code'), { recursive: true }); writeFileSync(path.join(orphan, 'claude-code', 'index.d.ts'), 'export {};\n'); }
  try {
    const env = { ...process.env, RIFF_HOME: home };
    const first = spawnSync(process.execPath, [CLI, 'install'], { encoding: 'utf8', env });
    assert.equal(first.status, 0, first.stderr);
    const [version] = readdirSync(path.join(home, 'versions')).filter((name) => /^\d/.test(name));
    const copy = path.join(home, 'versions', version);
    assert.equal(existsSync(path.join(copy, 'hosts')), false, 'the orphan folder is not copied');
    assert.equal(existsSync(path.join(copy, 'dashboard', 'node_modules')), false, 'the dashboard packages are not copied');
    assert.equal(existsSync(path.join(copy, 'node_modules', 'yaml')), true, 'the packages RIFF imports are copied');
    const size = sizeOf(copy);
    assert.ok(size < 5 * 1024 * 1024, `the installed version holds ${size} bytes`);
    // Installing again while the orphan is there is the same version, not a different content.
    const again = spawnSync(process.execPath, [CLI, 'install'], { encoding: 'utf8', env });
    assert.equal(again.status, 0, again.stderr);
  } finally {
    if (madeOrphan) rmSync(orphan, { recursive: true, force: true });
  }
});

// ---------- The post-edit hook on a blocking finding ----------

test('a HIGH finding in an edit parks the phase, emits phase_parked and sets its work aside, without the file of the finding', () => {
  const root = lifecycleFixture();
  roadmapFixture(root, [fixturePhase('build'), fixturePhase('next', 'P2', ['build'])]);
  execFileSync('git', ['add', 'ROADMAP.yaml'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Roadmap'], { cwd: root });
  runCli(root, 'wave', 'activate', 'build');
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'feature.js'), 'export const feature = true;\n');
  const secret = `sk_live_${'A'.repeat(32)}`;
  writeFileSync(path.join(root, 'src', 'config.js'), `export const key = '${secret}';\n`);
  const output = invokeHook(root, 'post-tool', { file_path: 'src/config.js' }, 'Write');
  assert.equal(output.decision, 'block');
  assert.match(output.reason, /refs\/riff\/set-aside\/build/);
  assert.match(output.reason, /riff wave restore build/);

  const state = JSON.parse(readFileSync(path.join(root, '.riff-data', 'state.json'), 'utf8'));
  const phase = state.phases.find((item) => item.id === 'build');
  assert.equal(phase.status, 'parked');
  assert.equal(phase.blockerKind, 'validation-failure');
  assert.equal(state.humanAction.phase, 'build');
  assert.equal(state.activeWave, null);
  assert.deepEqual(phase.keptWork.files, ['src/feature.js']);
  assert.match(output.reason, /out of the kept commit[^\n]*src\/config\.js/);
  const events = readFileSync(path.join(root, '.riff-data', 'events.ndjson'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const types = events.map((entry) => entry.type);
  assert.ok(types.includes('phase_parked'), types.join(', '));
  assert.ok(types.includes('phase_work_kept'), types.join(', '));
  assert.equal(events.find((entry) => entry.type === 'phase_parked').kind, 'validation-failure');

  const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: root, encoding: 'utf8' }).split('\n').filter((line) => line && !line.includes('.riff-data'));
  assert.deepEqual(status, ['?? src/config.js'], 'only the file of the finding is left in the working tree');
  assert.equal(readFileSync(path.join(root, 'src', 'config.js'), 'utf8'), `export const key = '${secret}';\n`);
  const kept = execFileSync('git', ['show', `${phase.keptWork.ref}:src/feature.js`], { cwd: root, encoding: 'utf8' });
  assert.equal(kept, 'export const feature = true;\n');
  for (const commit of [phase.keptWork.commit, phase.keptWork.staged]) {
    const files = execFileSync('git', ['ls-tree', '-r', '--name-only', commit], { cwd: root, encoding: 'utf8' }).split('\n');
    assert.ok(!files.includes('src/config.js'), `the kept commit ${commit} has no copy of the secret file`);
  }
  const objects = execFileSync('git', ['cat-file', '--batch-all-objects', '--batch'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.ok(!objects.includes(secret), 'no Git object holds the secret');
  runCli(root, 'wave', 'restore', 'build');
  assert.equal(readFileSync(path.join(root, 'src', 'feature.js'), 'utf8'), 'export const feature = true;\n');
});

// ---------- The state lock ----------

test('lockHeld tells a live holder from a lock a crash left, and counts a lock it cannot read as held', () => {
  const dir = temporary('lock');
  const lock = path.join(dir, 'write.lock');
  assert.equal(lockHeld(lock), false, 'no lock');
  writeFileSync(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  assert.equal(lockHeld(lock), true, 'held by this live process');
  const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
  writeFileSync(lock, JSON.stringify({ pid: Number(dead.stdout), at: new Date().toISOString() }));
  assert.equal(lockHeld(lock), false, 'its process is gone');
  writeFileSync(lock, 'not json');
  assert.equal(lockHeld(lock), true, 'damaged content may still belong to a live process');
  rmSync(lock);
  mkdirSync(lock);
  assert.equal(lockHeld(lock), true, 'a folder in its place');
});

test('a lock whose folder cannot be read is never treated as missing or removed', { skip: process.getuid?.() === 0 && 'root reads every folder' }, () => {
  const dir = temporary('lock-denied');
  const locked = path.join(dir, 'state');
  mkdirSync(locked);
  writeFileSync(path.join(locked, 'write.lock'), JSON.stringify({ pid: 999999, at: new Date().toISOString() }));
  chmodSync(locked, 0o000);
  try {
    assert.equal(lockHeld(path.join(locked, 'write.lock')), true);
    assert.throws(() => withFileLock(path.join(locked, 'write.lock'), () => 'ran'), (error) => !(error instanceof TypeError));
  } finally { chmodSync(locked, 0o700); }
  assert.equal(existsSync(path.join(locked, 'write.lock')), true);
});

test('a stale lock does not hold relink back, a live one does', () => {
  const root = temporary('relink');
  mkdirSync(path.join(root, '.riff-data'), { recursive: true });
  writeFileSync(path.join(root, '.riff-data', 'state.json'), JSON.stringify({ version: 1, phases: [] }));
  const lock = path.join(root, '.riff-data', 'write.lock');
  const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
  writeFileSync(lock, JSON.stringify({ pid: Number(dead.stdout), at: new Date().toISOString() }));
  assert.equal(activeWork(root), null);
  writeFileSync(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  assert.match(activeWork(root), /holds the state lock/);
});

test('a second process waiting for a held lock gets the busy error, and takes it once the holder is gone', async () => {
  const dir = temporary('lock-live');
  const lock = path.join(dir, 'write.lock');
  const holder = spawn(process.execPath, ['--input-type=module', '-e', `import { withFileLock } from ${JSON.stringify(path.join(PLUGIN_ROOT, 'lib', 'core', 'lock.mjs'))}; withFileLock(${JSON.stringify(lock)}, () => { process.stdout.write('held'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500); });`], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve) => holder.stdout.once('data', resolve));
  assert.throws(() => withFileLock(lock, () => 'ran'), (error) => error.code === 'RIFF_LOCK_BUSY');
  await new Promise((resolve) => holder.once('exit', resolve));
  assert.equal(withFileLock(lock, () => 'ran'), 'ran');
});

// ---------- Host payload detection ----------

test('only a payload with the Claude Code common fields is recognized as Claude Code', () => {
  const own = claudeTurnEnd.input();
  assert.equal(claudeTurnEnd.recognizes(own), true);
  assert.equal(claudeTurnEnd.recognizes({ ...own, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} }), true);
  assert.equal(claudeTurnEnd.recognizes(codexTurnEnd.input()), false, 'the other host');
  assert.equal(codexTurnEnd.recognizes(own), false);
  for (const [label, payload] of [
    ['an empty object', {}],
    ['a payload of an unknown host', { session: 'x', event: 'stop' }],
    ['no session ID', { ...own, session_id: undefined }],
    ['no event name', { ...own, hook_event_name: undefined }],
    ['no transcript path field', Object.fromEntries(Object.entries(own).filter(([key]) => key !== 'transcript_path'))],
    ['a turn ID, even undefined', { ...own, turn_id: undefined }],
    ['an array', []],
    ['null', null],
  ]) assert.equal(claudeTurnEnd.recognizes(payload), false, label);
});

// ---------- Untracked files at the end of a run ----------

test('riff finish --check refuses untracked files and names them', () => {
  const root = lifecycleFixture();
  writeFileSync(path.join(root, 'stray-notes.txt'), 'draft\n');
  const result = spawnSync(process.execPath, [CLI, 'finish', '--check'], { cwd: root, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /untracked files before finishing: stray-notes\.txt/);
});
