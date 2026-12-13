import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { claudeHookCommand, cleanup, CLI, fixture, fixturePhase, gitCommit, invokeHook, lifecycleFixture, linkedWorktree, REPOSITORY, roadmapFixture, runCli } from './helpers/cli.mjs';

test.after(cleanup);

test('session start exposes portable taste guidance without modifying shared conventions', () => {
  for (const scope of ['production', 'scratch']) {
    const root = fixture();
    const taste = '# Existing Claude taste\n\nPreserve the approved design.\n';
    writeFileSync(path.join(root, 'taste.md'), taste);
    runCli(root, 'init', '--project-root', root, '--non-interactive', '--scope', scope);
    const output = execFileSync(process.execPath, [CLI, 'hook', 'session-start'], {
      cwd: root,
      encoding: 'utf8',
      input: JSON.stringify({ source: 'resume' }),
    });
    const hook = JSON.parse(output).hookSpecificOutput;
    assert.equal(hook.hookEventName, 'SessionStart');
    assert.match(hook.additionalContext, /read project taste\.md when present/);
    assert.match(hook.additionalContext, /apply the relevant design skills/);
    assert.match(hook.additionalContext, /verify the rendered result in the browser/);
    assert.match(hook.additionalContext, /learn-stack skill/);
    for (const relative of ['references/taste.md', 'references/taste/frontend.md', 'references/taste/stacks/nowstack.md', 'skills/learn-stack/SKILL.md']) {
      assert.equal(existsSync(path.join(root, '.riff-cli', relative)), true, relative);
    }
    assert.equal(readFileSync(path.join(root, 'taste.md'), 'utf8'), taste);
    assert.equal(existsSync(path.join(root, 'taste')), false, 'init and session start do not bootstrap project taste');
    assert.equal(existsSync(path.join(root, 'references')), false, 'hooks do not create research artifacts');
  }
});

test('Git pre-commit scans index bytes despite unstaged edits, missing files and unusual names', () => {
  const root = fixture();
  runCli(root, 'init', '--project-root', root, '--non-interactive');
  const file = 'credential with space\nand newline.txt';
  const absolute = path.join(root, file);
  const secret = 'AK' + 'IA' + 'A'.repeat(16);
  const stage = () => execFileSync('git', ['add', '--', file], { cwd: root });
  const check = () => spawnSync(path.join(root, '.git/hooks/pre-commit'), [], { cwd: root, encoding: 'utf8' });
  writeFileSync(absolute, secret);
  stage();
  writeFileSync(absolute, 'redacted');
  assert.equal(check().status, 1, 'unstaged redaction cannot hide an indexed secret');
  rmSync(absolute);
  assert.equal(check().status, 1, 'worktree removal cannot hide an indexed secret');
  writeFileSync(absolute, 'redacted');
  stage();
  writeFileSync(absolute, secret);
  assert.equal(check().status, 0, 'only the safe staged bytes are being committed');
  execFileSync('git', ['-c', 'user.name=Hook Test', '-c', 'user.email=hook@example.invalid', 'commit', '-qm', 'Safe fixture'], { cwd: root });
  rmSync(absolute);
  symlinkSync(secret, absolute);
  stage();
  assert.equal(check().status, 1, 'a staged file type change must also be scanned');
});

test('pre-commit rejects private env files but permits sanitized example templates', () => {
  const root = fixture();
  for (const file of ['.env', 'nested/.env.production', '.env.example', 'nested/.env.production.example', '.envoy']) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), 'SERVICE_URL=https://example.invalid\n');
    execFileSync('git', ['add', '--', file], { cwd: root });
    const result = spawnSync(process.execPath, [CLI, 'hook', 'git-pre-commit'], { cwd: root, encoding: 'utf8' });
    const privateFile = file === '.env' || file === 'nested/.env.production';
    assert.equal(result.status, privateFile ? 1 : 0, `${file}: ${result.stderr}`);
    if (privateFile) assert.match(result.stderr, /Private environment file/);
    execFileSync('git', ['rm', '--cached', '--', file], { cwd: root });
  }
});

test('Git hooks resolve the CLI from the main checkout in a linked worktree', () => {
  const root = lifecycleFixture();
  assert.ok(existsSync(path.join(root, '.riff-data', 'state.json')), 'init creates the main checkout state');
  const hook = readFileSync(path.join(root, '.git', 'hooks', 'pre-commit'), 'utf8');
  assert.match(hook, /--git-common-dir/);
  assert.ok(hook.includes(path.join(realpathSync(path.join(root, '.riff-cli')), 'bin', 'riff.mjs')), 'the wrapper keeps the absolute path of the installed copy as a fallback');

  const main = gitCommit(root, '--allow-empty', '-m', 'Main checkout commit');
  assert.equal(main.status, 0, main.stderr);
  assert.doesNotMatch(main.stderr, /skipping RIFF/);

  const worktree = linkedWorktree(root, 'feature');
  assert.equal(existsSync(path.join(worktree, '.riff-cli')), false, 'the framework link is machine-local and absent from new worktrees');
  const empty = gitCommit(worktree, '--allow-empty', '-m', 'Worktree commit');
  assert.equal(empty.status, 0, empty.stderr);
  assert.doesNotMatch(empty.stderr, /Cannot find module/);
  writeFileSync(path.join(worktree, 'feature.txt'), 'feature\n');
  execFileSync('git', ['add', '--', 'feature.txt'], { cwd: worktree });
  const file = gitCommit(worktree, '-m', 'Worktree file');
  assert.equal(file.status, 0, file.stderr);
  assert.equal(existsSync(path.join(worktree, '.riff-data')), false, 'hooks never create state in a worktree without it');

  // The CLI really runs in the worktree: its secret scan still blocks.
  writeFileSync(path.join(worktree, '.env'), 'SERVICE_URL=https://example.invalid\n');
  execFileSync('git', ['add', '-f', '--', '.env'], { cwd: worktree });
  const secret = gitCommit(worktree, '-m', 'Private env');
  assert.equal(secret.status, 1);
  assert.match(secret.stderr, /Private environment file/);
});

test('Git hooks without any reachable CLI skip checkouts without state and block those with state', () => {
  const root = lifecycleFixture();
  const worktree = linkedWorktree(root, 'offline');
  for (const name of ['pre-commit', 'commit-msg']) {
    const file = path.join(root, '.git', 'hooks', name);
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll(path.join(realpathSync(path.join(root, '.riff-cli')), 'bin', 'riff.mjs'), path.join(root, 'missing-install', 'bin', 'riff.mjs')));
  }
  renameSync(path.join(root, '.riff-cli'), path.join(root, '.riff-cli-away'));
  try {
    const skipped = gitCommit(worktree, '--allow-empty', '-m', 'No CLI, no state');
    assert.equal(skipped.status, 0, skipped.stderr);
    assert.match(skipped.stderr, /skipping RIFF Git checks/);
    assert.doesNotMatch(skipped.stderr, /Cannot find module/);

    const blocked = gitCommit(root, '--allow-empty', '-m', 'No CLI, with state');
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /RIFF CLI or Node is unavailable; run riff resync/);
    assert.doesNotMatch(blocked.stderr, /Cannot find module/);
  } finally {
    renameSync(path.join(root, '.riff-cli-away'), path.join(root, '.riff-cli'));
  }
});

test('Claude Code session hooks resolve the CLI in a linked worktree without creating state', () => {
  const root = lifecycleFixture();
  const worktree = linkedWorktree(root, 'session');
  const runHook = (cwd, eventName, payload) => spawnSync('/bin/sh', ['-c', claudeHookCommand(root, eventName)], { cwd, encoding: 'utf8', input: JSON.stringify(payload) });

  for (const eventName of ['SessionStart', 'PreToolUse', 'PostToolUse', 'Stop', 'SessionEnd']) {
    const result = runHook(worktree, eventName, { tool_name: 'Bash', tool_input: { command: 'ls' } });
    assert.equal(result.status, 0, `${eventName}: ${result.stderr}`);
    assert.doesNotMatch(result.stderr, /Cannot find module/);
  }
  const blocked = runHook(worktree, 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'git reset --hard HEAD~3' } });
  assert.equal(blocked.status, 0, blocked.stderr);
  assert.equal(JSON.parse(blocked.stdout).hookSpecificOutput.permissionDecision, 'deny', 'the safety guard still runs in the worktree');
  assert.equal(existsSync(path.join(worktree, '.riff-data')), false, 'session hooks never create state in a worktree without it');

  const settings = JSON.parse(readFileSync(path.join(root, '.claude', 'settings.local.json'), 'utf8'));
  const postMatchers = settings.hooks.PostToolUse.filter((group) => group.hooks.some((hook) => hook.command.includes('riff-managed-hook:'))).map((group) => group.matcher);
  assert.deepEqual(postMatchers, ['Edit|Write|MultiEdit|NotebookEdit|mcp__.*'], 'Claude Code Bash calls skip the post-edit hook');

  const main = runHook(root, 'SessionStart', { source: 'startup' });
  assert.equal(main.status, 0, main.stderr);
  assert.match(readFileSync(path.join(root, '.riff-data', 'events.ndjson'), 'utf8'), /hook_session_start/, 'the main checkout still records events');
});

test('live Stripe secrets are detected before tools, after edits and before commits', () => {
  const root = fixture();
  for (const prefix of ['sk', 'rk']) {
    const secret = prefix + '_live_' + 'A'.repeat(32);
    const before = invokeHook(root, 'pre-tool', { cmd: `echo ${secret}` });
    assert.equal(before.hookSpecificOutput.permissionDecision, 'deny');
    writeFileSync(path.join(root, 'credential.txt'), secret);
    assert.equal(invokeHook(root, 'post-tool', { file_path: 'credential.txt' }, 'Write').decision, 'block');
    execFileSync('git', ['add', '--', 'credential.txt'], { cwd: root });
    const commit = spawnSync(process.execPath, [CLI, 'hook', 'git-pre-commit'], { cwd: root, encoding: 'utf8' });
    assert.equal(commit.status, 1, commit.stderr);
  }
  assert.deepEqual(invokeHook(root, 'pre-tool', { command: 'echo sk_test_example' }), {});
});

test('destructive guard rejects force pushes and table drops while retaining safe controls', () => {
  const root = fixture();
  const denied = [
    ['git', 'push', '--force'], ['git', 'push', 'origin', 'main', '-f'],
    ['git', 'push', '--force=true'], ['git', 'push', '--force;', 'echo', 'done'], ['DROP', 'TABLE', 'customers'],
    ['git', 'reset', '--hard'],
  ];
  for (const words of denied) {
    for (const field of ['command', 'cmd']) {
      const result = invokeHook(root, 'pre-tool', { [field]: words.join(' ') });
      assert.equal(result.hookSpecificOutput?.permissionDecision, 'deny', words.join(' '));
    }
  }
  for (const words of [['git', 'push', 'origin', 'main'], ['git', 'push', '--force-with-lease'], ['git', 'diff'], ['SELECT', '*', 'FROM', 'customers']]) {
    assert.deepEqual(invokeHook(root, 'pre-tool', { command: words.join(' ') }), {});
  }
});

test('boundary warnings distinguish the current root, descendants and siblings, with no personal path built in', () => {
  const root = fixture();
  assert.deepEqual(invokeHook(root, 'pre-tool', { command: `cat "${root}/file with spaces.md"` }), {});
  assert.deepEqual(invokeHook(root, 'pre-tool', { file_path: root }), {});
  assert.deepEqual(invokeHook(REPOSITORY, 'pre-tool', { command: `cat "${REPOSITORY}/README.md"` }), {});
  const sibling = invokeHook(root, 'pre-tool', { command: `cat ${root}-other/file.md` });
  assert.match(sibling.hookSpecificOutput.additionalContext, /outside the current Git repository/);
  const parent = invokeHook(root, 'pre-tool', { command: `cat ${root}/../outside.md` });
  assert.match(parent.hookSpecificOutput.additionalContext, /outside the current Git repository/);
  // A checkout of RIFF itself at any place is an ordinary outside path, never a special legacy repository.
  const otherCheckout = invokeHook(root, 'pre-tool', { command: `cat ${path.join(homedir(), 'DEV', 'frameworks', 'riff', 'README.md')}` });
  assert.match(otherCheckout.hookSpecificOutput.additionalContext, /outside the current Git repository/);
  assert.doesNotMatch(readFileSync(path.join(REPOSITORY, 'riff', 'lib', 'hooks', 'pre-tool.mjs'), 'utf8'), /frameworks/);
});

test('phase diagnostic scripts do not trigger orphan warnings but still receive secret checks', () => {
  const root = fixture();
  const directory = path.join(root, '.planning/phases/140-loading-performance');
  mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'measure-cold.mjs');
  writeFileSync(file, 'console.log("diagnostic");\n');
  assert.deepEqual(invokeHook(root, 'post-tool', { command: `*** Update File: ${file}` }, 'apply_patch'), {});
  writeFileSync(file, 'const credential = "' + 'sk' + '_live_' + 'A'.repeat(32) + '";\n');
  assert.equal(invokeHook(root, 'post-tool', { command: `*** Update File: ${file}` }, 'apply_patch').decision, 'block');
});

test('route-shaped test fixtures are not treated as production endpoints', () => {
  const root = fixture();
  const file = path.join(root, 'api.test.ts');
  writeFileSync(file, 'const handler = () => request.json();\n');
  assert.deepEqual(invokeHook(root, 'post-tool', { command: `*** Update File: ${file}` }, 'apply_patch'), {});
  const route = path.join(root, 'api.ts');
  writeFileSync(route, 'const handler = () => request.json();\n');
  assert.match(invokeHook(root, 'post-tool', { command: `*** Update File: ${route}` }, 'apply_patch').hookSpecificOutput.additionalContext, /without visible schema validation/);
});

test('session start reacts to /clear, lets product definition ask, and restores the active checkpoint', () => {
  const root = lifecycleFixture();
  roadmapFixture(root, [fixturePhase('build')]);
  const hooks = JSON.parse(readFileSync(path.join(root, '.codex', 'hooks.json'), 'utf8')).hooks;
  assert.match(hooks.SessionStart[0].matcher, /\bclear\b/);
  runCli(root, 'wave', 'activate', 'build');
  runCli(root, 'wave', 'checkpoint', 'build', '--summary', 'Filters render on desktop', '--next', 'Verify the 375px layout');
  const output = execFileSync(process.execPath, [CLI, 'hook', 'session-start'], { cwd: root, encoding: 'utf8', input: JSON.stringify({ source: 'clear' }) });
  const context = JSON.parse(output).hookSpecificOutput.additionalContext;
  assert.match(context, /start and evolve skills interview them/);
  assert.match(context, /Resume interrupted phase build/);
  assert.match(context, /Last checkpoint: Filters render on desktop Next: Verify the 375px layout/);
});
