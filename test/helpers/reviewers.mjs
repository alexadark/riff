import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CLI = fileURLToPath(new URL('../../riff/bin/riff.mjs', import.meta.url));

export const roots = [];

export const areas = ['product', 'stories', 'journeys', 'wireframes', 'design', 'data', 'architecture', 'verification', 'risks', 'roadmap', 'decisions', 'diagrams'];

export const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

export function write(root, file, value) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), typeof value === 'string' ? value : JSON.stringify(value));
}

export const read = (root, file) => JSON.parse(readFileSync(path.join(root, file), 'utf8'));

// Fake reviewer CLIs: each model's behavior comes from fake-plan.json, every call is logged.
export const FAKE = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const via = process.env.FAKE_VIA_OVERRIDE || path.basename(process.argv[1]).replace('fake-', '');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log({ codex: 'codex-cli 0.0.0-fake', opencode: 'opencode v0.0.0-fake', agy: '0.0.0-fake' }[via] ?? '0.0.0 (Claude Code fake)'); process.exit(0); }
if (args[0] === 'login') process.exit(0);
const dir = path.dirname(process.argv[1]);
const plan = JSON.parse(fs.readFileSync(path.join(dir, 'fake-plan.json'), 'utf8'));
const model = args[args.indexOf(via === 'claude' || via === 'agy' ? '--model' : '-m') + 1];
// agy takes the prompt as the value of --print; the other CLIs read it from standard input.
const prompt = via === 'agy' ? (args.find((arg) => arg.startsWith('--print=')) ?? '').slice('--print='.length) : fs.readFileSync(0, 'utf8');
fs.appendFileSync(path.join(dir, 'fake-calls.log'), via + ':' + model + ' ' + (prompt.includes('Review type: ') ? 'prompt-ok' : 'prompt-missing') + (prompt.includes('Already deferred to a human') ? ' deferred' : '') + (prompt.includes('Re-review: ') && prompt.includes('Missing authorization check') ? ' recheck' : '') + '\\n');
const behavior = plan[via + ':' + model] || 'pass';
// opencode reports a provider failure as an error event in its JSONL stream.
const emit = (event) => console.log(JSON.stringify({ timestamp: 0, sessionID: 'ses_fake', ...event }));
if (via === 'opencode') {
  // The review must run the dedicated read-only agent on a private server, where its inline config applies.
  const agent = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || '{}').agent?.[args[args.indexOf('--agent') + 1]];
  if (!args.includes('--standalone') || args[args.indexOf('--agent') + 1] !== 'riff-review' || agent?.permission?.['*'] !== 'deny' || agent.permission.shell) { console.error('fake opencode: unsafe reviewer agent'); process.exit(3); }
}
if (via === 'agy') {
  // The review must run sandboxed, with shell commands and file writes denied.
  const settings = JSON.parse(args[args.indexOf('--settings') + 1] || '{}');
  const deny = settings.permissions?.deny ?? [];
  if (!args.includes('--sandbox') || !deny.includes('command(*)') || !deny.includes('write_file(*)')) { console.error('fake agy: unsafe reviewer settings'); process.exit(3); }
}
if (behavior === 'quota' && via === 'agy') { console.log(JSON.stringify({ conversation_id: '', status: 'ERROR', response: '', error: "You've hit your usage limit.", finished_reason: 'error' })); process.exit(1); }
if (behavior === 'quota' && via === 'opencode') { emit({ type: 'error', error: { name: 'APIError', data: { message: 'Insufficient balance (402)' } } }); process.exit(0); }
if (behavior === 'quota') { console.error("ERROR: You've hit your usage limit."); process.exit(1); }
const verdicts = {
  pass: { status: 'pass', summary: 'Fake reviewer saw the outcome.', evidence: ['Read README.md and the staged diff.'], findings: [] },
  'pass-with-high': { status: 'pass', summary: 'Looks fine.', evidence: ['Read README.md.'], findings: [{ severity: 'HIGH', title: 'Missing authorization check', location: 'README.md:1', evidence: 'No check before write.', recommendation: 'Add the check.' }] },
};
// A functional review answers each numbered done_when line of the prompt.
const block = prompt.includes('Review type: functional') ? (prompt.split('\\ndone_when:\\n')[1] ?? '').split('\\nverify:')[0] : null;
const criteria = block === null ? null : block.split('\\n').map((row) => row.match(/^(\\d+)\\. (.*)$/)).filter(Boolean).map((match) => ({ index: Number(match[1]), text: match[2], verdict: 'met', file: 'README.md', line: 1, note: 'Fake check.' }));
const body = behavior === 'invalid' ? 'not json' : JSON.stringify({ ...verdicts[behavior], criteria });
if (via === 'codex') fs.writeFileSync(args[args.indexOf('-o') + 1], body);
else if (via === 'opencode') {
  emit({ type: 'step_start', part: { type: 'step-start' } });
  emit({ type: 'text', part: { type: 'text', text: 'Reading the diff first.' } });
  emit({ type: 'tool_use', part: { type: 'tool', tool: 'read', state: { status: 'completed' } } });
  emit({ type: 'text', part: { type: 'text', text: 'Here is the verdict:\\n\\\`\\\`\\\`json\\n' + body + '\\n\\\`\\\`\\\`' } });
  emit({ type: 'step_finish', part: { type: 'step-finish', reason: 'stop' } });
}
else if (via === 'agy') console.log(JSON.stringify({ conversation_id: 'fake', status: 'SUCCESS', response: body + '\\n', structured_output: behavior === 'invalid' ? undefined : JSON.parse(body), usage: {} }));
else console.log(JSON.stringify({ is_error: false, result: body, structured_output: behavior === 'invalid' ? undefined : JSON.parse(body), modelUsage: { 'claude-opus-5-5': {} } }));
`;

export function cli(root, env, ...args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, ...baseEnv(root), ...env } });
  return { status: result.status, text: `${result.stdout ?? ''}${result.stderr ?? ''}`, stdout: result.stdout };
}

export function baseEnv(root) {
  return { HOME: path.join(root, '.fixture-home'), CODEX_HOME: path.join(root, '.fixture-home/.codex'), RIFF_IDEAS_FILE: path.join(root, '.fixture-home/ideas.ndjson'),
    RIFF_REVIEW_CODEX_BIN: path.join(root, '.fixture-home/fake-codex'), RIFF_REVIEW_CLAUDE_BIN: path.join(root, '.fixture-home/fake-claude'),
    RIFF_REVIEW_OPENCODE_BIN: path.join(root, '.fixture-home/fake-opencode'), RIFF_REVIEW_AGY_BIN: path.join(root, '.fixture-home/fake-agy'), CLAUDECODE: '1' };
}

export function ok(root, ...args) {
  const result = cli(root, {}, ...args);
  assert.equal(result.status, 0, result.text);
  return result.stdout;
}

export function rejected(root, pattern, ...args) {
  const result = cli(root, {}, ...args);
  assert.notEqual(result.status, 0, result.text);
  assert.match(result.text, pattern);
}

export function plan(root, value) { write(root, '.fixture-home/fake-plan.json', value); }

export const calls = (root) => { try { return readFileSync(path.join(root, '.fixture-home/fake-calls.log'), 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };

export function review(root, ...args) { return JSON.parse(ok(root, 'review', 'run', ...args)); }

// Runs the record command exactly as the bridge printed it.
export function record(root, command) {
  const result = spawnSync('sh', ['-c', command.replace(/^riff /, `"${process.execPath}" "${CLI}" `)], { cwd: root, encoding: 'utf8', env: { ...process.env, ...baseEnv(root) } });
  return { status: result.status, text: `${result.stdout}${result.stderr}` };
}

export function commit(root, message = 'Fixture change') {
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message);
}

export function fixture() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'riff-review-bridge-')));
  roots.push(root);
  git(root, 'init', '-q');
  for (const via of ['codex', 'claude', 'opencode', 'agy']) { write(root, `.fixture-home/fake-${via}`, FAKE); chmodSync(path.join(root, `.fixture-home/fake-${via}`), 0o755); }
  plan(root, {});
  write(root, '.gitignore', '.fixture-home/\n.riff-cli\n.agents/\n.codex/\n.claude/\n');
  write(root, 'README.md', 'baseline\n');
  write(root, 'PROJECT.md', 'Fixture contract\n');
  write(root, 'taste.md', 'Fixture conventions\n');
  write(root, 'ROADMAP.yaml', { version: 1, project: { name: 'Fixture' }, phases: [{ id: 'a', title: 'Fixture a', outcome: 'README announces the feature', priority: 'P2', depends_on: [], done_when: ['README contains feature'] }] });
  git(root, 'add', '--', '.gitignore', 'README.md', 'PROJECT.md', 'taste.md', 'ROADMAP.yaml');
  commit(root, 'Baseline');
  ok(root, 'init', '--project-root', root, '--non-interactive');
  ok(root, 'wave', 'sync');
  return root;
}

export function enroll(root) {
  write(root, 'docs/specs/readiness.json', { version: 1, areas: Object.fromEntries(areas.map((area) => [area, { files: ['PROJECT.md'] }])) });
  ok(root, 'discovery', 'snapshot');
}

export function validatedCandidate(root) {
  ok(root, 'wave', 'activate', 'a');
  write(root, 'README.md', 'feature\n');
  git(root, 'add', '--', 'README.md');
  ok(root, 'wave', 'validate', 'a', '--run', '--command', JSON.stringify([process.execPath, '-e',
    'require("node:assert/strict").match(require("node:fs").readFileSync("README.md", "utf8"), /feature/)']), '--paths', '["README.md"]');
}

export function cleanup() {
  roots.forEach((root) => rmSync(root, { recursive: true, force: true }));
}
