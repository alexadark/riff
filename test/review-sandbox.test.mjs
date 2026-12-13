import assert from 'node:assert/strict';
import { chmodSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { sandboxFailure } from '../riff/lib/review/runners/codex.mjs';
import { cleanup, cli, fixture, git, ok, read, write } from './helpers/reviewers.mjs';

test.after(cleanup);

const FAILURE = 'bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted';
const command = (output, exitCode) => JSON.stringify({ type: 'item.completed', item: { id: 'item_1', type: 'command_execution', command: 'cat notes.md', aggregated_output: output, exit_code: exitCode, status: exitCode === 0 ? 'completed' : 'failed' } });
const message = (text) => JSON.stringify({ type: 'item.completed', item: { id: 'item_2', type: 'agent_message', text } });

test('a sandbox failure is real only when the reviewer CLI reports it or every command failed with it', () => {
  const cases = [
    ['a file the reviewer read quotes the failure', [command(`notes\n${FAILURE}\n`, 0)], '', false],
    ['the reviewer quotes the failure in its message', [command('ok\n', 0), message(`The runner matches "${FAILURE}".`)], '', false],
    ['a failed command printed a quoting file while another command succeeded', [command('ok\n', 0), command(`${FAILURE}\ncat: missing: No such file or directory\n`, 1)], '', false],
    ['no command ran and nothing was reported', [message('done')], '', false],
    ['every command failed with the sandbox error', [command(`${FAILURE}\n`, 1), command(`${FAILURE}\n`, 1)], '', true],
    ['the CLI reports the failure on its standard error', [], 'error: Landlock sandbox failed to start\n', true],
    ['the CLI reports the failure as an error event', [JSON.stringify({ type: 'error', message: 'seccomp filter could not be applied' })], '', true],
    ['a line that is not an event carries the failure', [FAILURE], '', true],
  ];
  for (const [name, lines, stderr, real] of cases) assert.equal(Boolean(sandboxFailure(lines.join('\n'), stderr)), real, name);
});

// A stand-in reviewer CLI that prints the reviewed file as the output of a command, the way the real one does.
// With FAKE_SANDBOX_DOWN its only command fails with the sandbox error instead.
const QUOTING_REVIEWER = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('codex-cli 0.0.0-fake'); process.exit(0); }
if (args[0] === 'login') process.exit(0);
fs.readFileSync(0, 'utf8');
const down = Boolean(process.env.FAKE_SANDBOX_DOWN);
const output = down ? ${JSON.stringify(`${FAILURE}\n`)} : fs.readFileSync(path.join(args[args.indexOf('-C') + 1], 'README.md'), 'utf8');
const emit = (event) => console.log(JSON.stringify(event));
emit({ type: 'thread.started', thread_id: 'fake' });
emit({ type: 'item.completed', item: { id: 'item_0', type: 'command_execution', command: 'cat README.md', aggregated_output: output, exit_code: down ? 1 : 0, status: down ? 'failed' : 'completed' } });
emit({ type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text: 'README.md says: ' + output } });
fs.writeFileSync(args[args.indexOf('-o') + 1], JSON.stringify({ status: 'pass', summary: 'Read the file.', evidence: ['Read README.md.'], findings: [],
  criteria: [{ index: 1, text: 'README contains feature', verdict: 'met', file: 'README.md', line: 1, note: 'Read.' }] }));
`;

test('a review of files that quote the sandbox error is kept, and a reviewer whose sandbox is down is skipped', () => {
  const root = fixture();
  ok(root, 'wave', 'activate', 'a');
  write(root, 'README.md', `feature\n${FAILURE}\n`);
  git(root, 'add', '--', 'README.md');
  ok(root, 'wave', 'validate', 'a', '--run', '--command', JSON.stringify([process.execPath, '-e',
    'require("node:assert/strict").match(require("node:fs").readFileSync("README.md", "utf8"), /feature/)']), '--paths', '["README.md"]');
  const reviewer = path.join(root, '.fixture-home/quoting-codex');
  write(root, '.fixture-home/quoting-codex', QUOTING_REVIEWER);
  chmodSync(reviewer, 0o755);

  // The codex runner left the defaults but stays available to a project that declares it.
  write(root, '.riff-data/config.json', { ...read(root, '.riff-data/config.json'), reviewers: { roles: { functional: [{ via: 'codex', model: 'gpt-6.1-sol' }] } } });
  const kept = cli(root, { RIFF_REVIEW_CODEX_BIN: reviewer }, 'review', 'run', '--type', 'functional');
  assert.equal(kept.status, 0, kept.text);
  const result = JSON.parse(kept.stdout);
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.reviewer.skipped, []);

  const down = cli(root, { RIFF_REVIEW_CODEX_BIN: reviewer, FAKE_SANDBOX_DOWN: '1' }, 'review', 'run', '--type', 'functional');
  assert.notEqual(down.status, 0, down.text);
  assert.match(down.text, /sandbox-unavailable: bwrap: loopback: Failed RTM_NEWADDR/);
});
