import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { calls, cleanup, cli, fixture, ok, plan, read, record, review, validatedCandidate, write } from './helpers/reviewers.mjs';

test.after(cleanup);

const RIFF = fileURLToPath(new URL('../riff/', import.meta.url));
const CATALOG = JSON.parse(readFileSync(path.join(RIFF, 'references/model-profiles.json'), 'utf8'));

// The older single list of this repository's tests: Sol first, DeepSeek through opencode second.
const OLDER_CHAIN = [{ via: 'codex', model: 'gpt-6.1-sol' }, { via: 'opencode', model: 'venice/deepseek-v4-1-flash' }];

function configure(root, reviewers) {
  const config = read(root, '.riff-data/config.json');
  write(root, '.riff-data/config.json', { ...config, reviewers });
}

// A declared reviewer command: logs what it read on standard input, then answers, sleeps or fails.
const DECLARED = `const fs = require('node:fs');
const [log, mode] = process.argv.slice(2);
const prompt = fs.readFileSync(0, 'utf8');
fs.appendFileSync(log, JSON.stringify({ mode, prompt }) + '\\n');
if (mode === 'sleep') { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000); process.exit(0); }
console.log('Thinking first.');
console.log(JSON.stringify({ status: 'pass', summary: 'Declared reviewer read the change.', evidence: ['README.md:1'], findings: [] }));
`;

function declared(root, mode, label = mode, extra = {}) {
  write(root, '.fixture-home/declared.cjs', DECLARED);
  return { via: 'command', argv: [process.execPath, path.join(root, '.fixture-home/declared.cjs'), path.join(root, '.fixture-home/declared.log'), mode], family: 'stand-in', model: label, ...extra };
}

const declaredCalls = (root) => { try { return readFileSync(path.join(root, '.fixture-home/declared.log'), 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)); } catch { return []; } };

const artifactOf = (root, result) => read(root, result.artifact);

test('Sol out of quota falls back to DeepSeek through opencode, which records the review', () => {
  const root = fixture();
  configure(root, { chain: OLDER_CHAIN });
  plan(root, { 'codex:gpt-6.1-sol': 'quota' });
  validatedCandidate(root);
  const result = review(root, '--type', 'functional');
  assert.equal(result.status, 'pass');
  assert.equal(result.reviewer.id, 'opencode:venice/deepseek-v4-1-flash@default');
  assert.equal(result.reviewer.family, 'deepseek');
  assert.equal(result.reviewer.sameFamily, false);
  assert.equal(result.reviewer.cli, 'opencode v0.0.0-fake');
  assert.deepEqual(result.reviewer.skipped, [{ id: 'codex:gpt-6.1-sol@medium', reason: 'quota' }]);
  assert.deepEqual(calls(root), ['codex:gpt-6.1-sol prompt-ok', 'opencode:venice/deepseek-v4-1-flash prompt-ok']);
  assert.deepEqual(artifactOf(root, result).skipped, [{ profile: 'codex:gpt-6.1-sol', reason: 'unavailable', detail: 'quota' }]);
  const recorded = record(root, result.record);
  assert.equal(recorded.status, 0, recorded.text);
  const receipt = read(root, '.riff-data/receipts/a-functional.json');
  assert.equal(receipt.reviewer.id, 'opencode:venice/deepseek-v4-1-flash@default');
  assert.equal(receipt.model, 'opencode:venice/deepseek-v4-1-flash');
});

test('malformed output gets one retry before the next reviewer runs; an opencode error event counts as unavailable; an empty chain is an error', () => {
  const root = fixture();
  configure(root, { chain: OLDER_CHAIN });
  plan(root, { 'codex:gpt-6.1-sol': 'invalid' });
  validatedCandidate(root);
  const result = review(root, '--type', 'functional');
  assert.equal(result.reviewer.id, 'opencode:venice/deepseek-v4-1-flash@default');
  assert.deepEqual(result.reviewer.skipped.map((item) => item.reason), ['invalid-output: output is not JSON']);
  assert.deepEqual(calls(root).map((line) => line.split(' ')[0]), ['codex:gpt-6.1-sol', 'codex:gpt-6.1-sol', 'opencode:venice/deepseek-v4-1-flash']);
  plan(root, { 'codex:gpt-6.1-sol': 'quota', 'opencode:venice/deepseek-v4-1-flash': 'quota' });
  const failed = cli(root, {}, 'review', 'run', '--type', 'functional');
  assert.notEqual(failed.status, 0, failed.text);
  assert.match(failed.text, /no reviewer in the chain could run: codex:gpt-6.1-sol@medium \(quota\), opencode:venice\/deepseek-v4-1-flash@default \(quota\)/);
  assert.match(readFileSync(path.join(root, '.riff-data/events.ndjson'), 'utf8'), /review_unavailable/);
});

test('roles map each type to its own list, the older chain serves the other types, the catalog holds the defaults, and a declared command reviews through standard input', () => {
  // No model identifier in the code: every model named in the catalog is absent from the review modules.
  const models = new Set([...CATALOG.profiles.map((profile) => profile.model), ...Object.values(CATALOG.reviewers.roles).flat().map((profile) => profile.model)]);
  for (const file of readdirSync(path.join(RIFF, 'lib/review'), { recursive: true }).filter((name) => name.endsWith('.mjs'))) {
    const source = readFileSync(path.join(RIFF, 'lib/review', file), 'utf8');
    for (const model of models) assert.ok(!source.includes(model), `${file} names ${model}`);
  }
  assert.deepEqual(Object.keys(CATALOG.reviewers.roles).sort(), ['delivery', 'discovery', 'functional', 'security']);
  assert.ok(Object.values(CATALOG.reviewers.roles).flat().every((profile) => !/deepseek/i.test(profile.model)), 'DEC-012: DeepSeek left the default list');

  const fresh = fixture();
  validatedCandidate(fresh);
  // agy names the effort inside the model, so the label is the model's own level.
  assert.equal(review(fresh, '--type', 'functional').reviewer.id, `${CATALOG.reviewers.roles.functional[0].via}:${CATALOG.reviewers.roles.functional[0].model}@high`);

  const root = fixture();
  configure(root, { roles: { security: [declared(root, 'pass', 'house-model', { effort: 'low' })] }, chain: [{ via: 'claude', model: 'claude-opus-5-5' }], effort: { default: 'high' } });
  validatedCandidate(root);
  const { reviews: [functional, security] } = review(root, '--type', 'functional,security');
  assert.equal(functional.reviewer.id, 'claude:claude-opus-5-5@high');
  assert.equal(security.reviewer.id, 'command:house-model@low');
  const artifact = artifactOf(root, security);
  assert.equal(artifact.reviewer.route, 'declared');
  assert.equal(artifact.reviewer.model, 'house-model');
  assert.equal(artifact.reviewer.family, 'stand-in');
  assert.equal(artifactOf(root, functional).reviewer.route, 'bridge');
  const [seen] = declaredCalls(root);
  assert.match(seen.prompt, /Review type: security/);
  const sent = seen.prompt.slice(0, seen.prompt.indexOf('\n\n## Output\n\n'));
  assert.equal(artifact.prompt_sha256, createHash('sha256').update(sent).digest('hex'));
  assert.equal(record(root, security.record).status, 0);
});

test('a budget skips its profile once used, a profile that timed out is skipped until the run closes, doctor shows what is left, and when every profile is skipped the command lists the reasons', () => {
  const root = fixture();
  const slow = declared(root, 'sleep', 'slow', { timeoutSeconds: 1 });
  configure(root, {
    roles: { security: [slow, { via: 'codex', model: 'gpt-6.1-sol' }, { via: 'claude', model: 'claude-opus-5-5' }] },
    budget: { 'codex:gpt-6.1-sol': { max: 2, per: 'run' }, 'claude:claude-opus-5-5': { max: 1, per: 'since', since: '2000-01-01' } },
  });
  validatedCandidate(root);
  const first = review(root, '--type', 'security');
  assert.equal(first.reviewer.id, 'codex:gpt-6.1-sol@high');
  assert.deepEqual(artifactOf(root, first).skipped, [{ profile: 'command:slow', reason: 'unavailable', detail: 'timeout' }]);
  const second = review(root, '--type', 'security');
  assert.equal(second.reviewer.id, 'codex:gpt-6.1-sol@high');
  assert.deepEqual(artifactOf(root, second).skipped, [{ profile: 'command:slow', reason: 'skipped-after-timeout' }]);
  assert.equal(declaredCalls(root).length, 1, 'the slow profile is not tried again in the same run');
  assert.match(cli(root, {}, 'doctor').text, /reviewer budget codex:gpt-6\.1-sol: 0 of 2 left in run R-0001/);
  const third = review(root, '--type', 'security');
  assert.equal(third.reviewer.id, 'claude:claude-opus-5-5@high');
  assert.deepEqual(artifactOf(root, third).skipped.map((item) => item.reason), ['skipped-after-timeout', 'budget']);
  assert.deepEqual(read(root, '.riff-data/state.json').runs.current.review_counts, { 'codex:gpt-6.1-sol': 2, 'claude:claude-opus-5-5': 1 });
  assert.match(cli(root, {}, 'doctor').text, /reviewer budget claude:claude-opus-5-5: 0 of 1 left since 2000-01-01/);
  const exhausted = cli(root, {}, 'review', 'run', '--type', 'security');
  assert.notEqual(exhausted.status, 0, exhausted.text);
  assert.match(exhausted.text, /no reviewer in the chain could run: command:slow@high \(skipped-after-timeout\), codex:gpt-6\.1-sol@high \(budget\), claude:claude-opus-5-5@high \(budget\)/);
  // Without an open run nothing is skipped for an earlier timeout and the per-run budget is fresh; the dated one still counts.
  ok(root, 'run', 'close');
  const outside = review(root, '--type', 'security');
  assert.equal(outside.reviewer.id, 'codex:gpt-6.1-sol@high');
  assert.equal(declaredCalls(root).length, 2);
  assert.match(cli(root, {}, 'doctor').text, /reviewer budget codex:gpt-6\.1-sol: 2 of 2 per run, no run open/);
});

test('the artifact names the model that answered, not a side model listed first in the usage report, with the CLI version, the prompt fingerprint and the RIFF version', () => {
  const root = fixture();
  const sideModelFirst = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('9.9.9 (Claude Code side-model stand-in)'); process.exit(0); }
const prompt = fs.readFileSync(0, 'utf8');
fs.writeFileSync(path.join(path.dirname(process.argv[1]), 'claude-prompt.txt'), prompt);
const requested = args[args.indexOf('--model') + 1];
const criteria = (prompt.split('\\ndone_when:\\n')[1] ?? '').split('\\nverify:')[0].split('\\n').map((row) => row.match(/^(\\d+)\\. (.*)$/)).filter(Boolean).map((match) => ({ index: Number(match[1]), text: match[2], verdict: 'met', file: 'README.md', line: 1, note: 'Stand-in check.' }));
const verdict = { status: 'pass', summary: 'Answered by the requested model.', evidence: ['README.md:1'], findings: [], criteria };
console.log(JSON.stringify({ is_error: false, result: JSON.stringify(verdict), structured_output: verdict, modelUsage: { 'claude-haiku-5-5': { outputTokens: 40 }, [requested]: { outputTokens: 900 } } }));
`;
  write(root, '.fixture-home/fake-claude', sideModelFirst);
  chmodSync(path.join(root, '.fixture-home/fake-claude'), 0o755);
  configure(root, { chain: [{ via: 'claude', model: 'claude-opus-5-5' }] });
  validatedCandidate(root);
  const result = review(root, '--type', 'functional');
  assert.equal(result.reviewer.id, 'claude:claude-opus-5-5@medium');
  const artifact = artifactOf(root, result);
  assert.equal(artifact.reviewer.model, 'claude-opus-5-5');
  assert.equal(artifact.reviewer.requested_model, 'claude-opus-5-5');
  assert.equal(artifact.reviewer.cli_version, '9.9.9 (Claude Code side-model stand-in)');
  assert.equal(artifact.reviewer.route, 'bridge');
  assert.equal(artifact.prompt_sha256, createHash('sha256').update(readFileSync(path.join(root, '.fixture-home/claude-prompt.txt'), 'utf8')).digest('hex'));
  assert.equal(artifact.riff_version, cli(root, {}, '--help').text.match(/^RIFF (\S+)$/m)[1]);
  assert.deepEqual(artifact.skipped, []);
  assert.equal(record(root, result.record).status, 0);
});
