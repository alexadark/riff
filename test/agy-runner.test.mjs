// The agy reviewer bridge, the Google provider in the catalog, reviewer families and reviewers.requireCrossFamily.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { catalogProviders, eligibleProfiles, loadCatalog, normalizeInput, validateCatalog } from '../riff/lib/model-advice.mjs';
import { builderFamily, reviewerConfig, runReviewChain } from '../riff/lib/review/chain.mjs';
import * as agy from '../riff/lib/review/runners/agy.mjs';
import { canonicalFamily, runnerFor } from '../riff/lib/review/runners/index.mjs';
import * as opencode from '../riff/lib/review/runners/opencode.mjs';
import { calls, cleanup, fixture, plan, read, review, validatedCandidate, write } from './helpers/reviewers.mjs';

test.after(cleanup);
const scratch = [];
test.after(() => { while (scratch.length) rmSync(scratch.pop(), { recursive: true, force: true }); });

const VERDICT = { status: 'pass', summary: 'Read the diff.', evidence: ['README.md:1'], findings: [] };

// A stand-in agy: records its arguments and working folder, then prints what `script` says.
function standIn(script) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'riff-agy-')));
  scratch.push(dir);
  const bin = path.join(dir, 'agy');
  writeFileSync(bin, `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(path.join(dir, 'seen.json'))}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));
${script}
`);
  chmodSync(bin, 0o755);
  return { dir, env: { ...process.env, RIFF_REVIEW_AGY_BIN: bin }, seen: () => JSON.parse(readFileSync(path.join(dir, 'seen.json'), 'utf8')) };
}
const answer = (wrapper, code = 0) => `process.stdout.write(${JSON.stringify(JSON.stringify(wrapper))}); process.exit(${code});`;
const settings = { timeoutSeconds: 60 };
const entry = { via: 'agy', model: 'gemini-4-neon-high' };

test('agy runs sandboxed in the review folder, with the prompt attached to --print and every tool but reading denied', () => {
  const fake = standIn(answer({ status: 'SUCCESS', response: '', structured_output: VERDICT }));
  const workdir = fake.dir;
  const outcome = agy.run(entry, 'high', '--looks like a flag\nReview type: functional', workdir, settings, fake.env);
  assert.deepEqual(outcome, { raw: JSON.stringify(VERDICT), model: 'gemini-4-neon-high' });
  const { args, cwd } = fake.seen();
  assert.equal(cwd, workdir);
  assert.ok(args.includes('--sandbox'));
  assert.equal(args[args.indexOf('--model') + 1], 'gemini-4-neon-high');
  assert.equal(args[args.indexOf('--output-format') + 1], 'json');
  assert.match(args[args.indexOf('--json-schema') + 1], /output\.schema\.json$/);
  assert.equal(args[args.indexOf('--print-timeout') + 1], '60s');
  assert.equal(args.at(-1), '--print=--looks like a flag\nReview type: functional', 'the prompt is one argument attached to the flag');
  assert.ok(!args.includes('-p') && !args.includes('--dangerously-skip-permissions'));
  const deny = JSON.parse(args[args.indexOf('--settings') + 1]).permissions.deny;
  for (const rule of ['command(*)', 'write_file(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)']) assert.ok(deny.includes(rule), rule);
  assert.equal(agy.family(entry), 'google');
  assert.equal(agy.label(entry), 'high');
  assert.equal(agy.label({ model: 'gemini-4-neon-xhigh' }), 'xhigh');
  assert.equal(agy.label({ model: 'gemini-pro-orchestrator' }), 'default');
  assert.equal(agy.label({ model: 'gemini-4-neon', effort: 'medium' }), 'medium');
  assert.equal(runnerFor('agy'), runnerFor('agy'));
});

test('agy output is taken strictly: structured output, else a response that is one JSON object, nothing else', () => {
  assert.deepEqual(agy.verdictText({ structured_output: VERDICT }), { raw: JSON.stringify(VERDICT) });
  assert.deepEqual(agy.verdictText({ response: ` ${JSON.stringify(VERDICT)}\n` }), { raw: JSON.stringify(VERDICT) });
  for (const response of ['Here is the verdict: {"status":"pass"}', '```json\n{"status":"pass"}\n```', '{"a":1}\n{"b":2}', '[1,2]', '"text"', '']) {
    assert.ok(agy.verdictText({ response }).invalid, JSON.stringify(response));
  }
  assert.equal(agy.verdictText({ structured_output: [VERDICT], response: '' }).invalid, 'no output message', 'a list is not a verdict');
});

test('agy failures map to the reasons the review chain knows', () => {
  const cases = [
    ['a missing CLI', null, { unavailable: 'cli-missing' }],
    ['a quota error', answer({ status: 'ERROR', error: "You've hit your usage limit." }, 1), { unavailable: 'quota' }],
    ['a sign-in error', answer({ status: 'ERROR', error: 'Not logged in: run agy login' }, 1), { unavailable: 'not-logged-in' }],
    ['an unknown model', answer({ status: 'ERROR', error: 'model gemini-9 not found' }, 1), { unavailable: 'model-unavailable' }],
    ['agy hitting its own time limit', answer({ status: 'ERROR', error: 'print timeout: time limit reached', finished_reason: 'error' }, 1), { unavailable: 'timeout' }],
    ['a crash with text on standard error', 'process.stderr.write("panic: boom\\n"); process.exit(2);', { unavailable: 'error: panic: boom' }],
    ['output that is not JSON', 'process.stdout.write("hello"); process.exit(0);', { invalid: 'output is not JSON' }],
    ['prose instead of a verdict', answer({ status: 'SUCCESS', response: 'Looks good to me.' }), { invalid: 'output is not one JSON object' }],
  ];
  for (const [label, script, expected] of cases) {
    const env = script === null ? { ...process.env, RIFF_REVIEW_AGY_BIN: path.join(tmpdir(), 'riff-no-such-agy') } : standIn(script).env;
    assert.deepEqual(agy.run(entry, 'high', 'Review type: functional', tmpdir(), settings, env), expected, label);
  }
  const denied = standIn(answer({ status: 'SUCCESS', response: '', denied_actions: [{ action: 'command', display_name: 'Bash' }] }));
  assert.match(agy.run(entry, 'high', 'Review type: functional', tmpdir(), settings, denied.env).invalid, /no output message; denied: Bash/);
});

test('agy is stopped at the review time limit, and a prompt too large for one argument is refused before the call', () => {
  const slow = standIn('setTimeout(() => {}, 60000);');
  const started = Date.now();
  // The process gets agy's own limit plus a margin; the chain passes the remaining run budget as timeoutMs.
  assert.deepEqual(agy.run(entry, 'high', 'Review type: functional', tmpdir(), { timeoutMs: 1 }, slow.env), { unavailable: 'timeout' });
  assert.ok(Date.now() - started < 30_000);
  const big = standIn(answer({ status: 'SUCCESS', structured_output: VERDICT }));
  assert.match(agy.run(entry, 'high', 'x'.repeat(agy.MAX_PROMPT_BYTES + 1), tmpdir(), settings, big.env).unavailable, /^prompt-too-large/);
});

test('the catalog accepts the Google provider and any provider it declares, and briefs allow Google by default', () => {
  const catalog = loadCatalog();
  assert.deepEqual(catalogProviders(catalog), ['anthropic', 'google', 'ollama', 'openai']);
  const google = catalog.profiles.filter((profile) => profile.provider === 'google').map((profile) => profile.id);
  assert.deepEqual(google, ['gemini_4_neon_low', 'gemini_4_neon_medium', 'gemini_4_neon_high', 'gemini_4_neon_xhigh', 'gemini_4_hydrogen_medium', 'gemini_4_hydrogen_high']);
  const brief = { task: 'Review', reasoningDifficulty: 'medium', dependencies: 'few', autonomy: 'high', verification: 'tests', lateErrorCost: 'medium' };
  const eligible = eligibleProfiles(normalizeInput(brief, catalog), catalog);
  assert.ok(eligible.some((profile) => profile.provider === 'google'));
  assert.ok(!eligible.some((profile) => profile.provider === 'ollama'), 'Ollama stays opt-in');
  const onlyGoogle = eligibleProfiles(normalizeInput({ ...brief, constraints: { providers: ['google'] } }, catalog), catalog);
  assert.deepEqual(onlyGoogle.map((profile) => profile.id), google);
  assert.throws(() => normalizeInput({ ...brief, constraints: { providers: ['mistral'] } }, catalog), /invalid providers/);

  const declared = { ...catalog, providers: ['anthropic', 'mistral'], profiles: [{ id: 'mistral_high', model: 'mistral-large', effort: 'high', provider: 'mistral', usage: 'A declared provider.' }] };
  assert.equal(validateCatalog(declared), declared);
  assert.throws(() => validateCatalog({ ...declared, providers: ['anthropic'] }), /provider mistral is not one of anthropic/);
  assert.throws(() => validateCatalog({ ...declared, providers: ['Not Valid'] }), /invalid model catalog providers/);
  assert.throws(() => validateCatalog({ ...catalog, profiles: [{ ...catalog.profiles[0], provider: 'unknown' }] }), /is not one of/);
});

test('the default reviewers are Gemini 4 Neon High through agy, with no Sol, and the codex runner stays available', () => {
  const { reviewers, roles } = loadCatalog();
  assert.deepEqual(reviewers.roles, {
    functional: [{ via: 'agy', model: 'gemini-4-neon-high' }],
    security: [{ via: 'agy', model: 'gemini-4-neon-high' }],
    delivery: [{ via: 'agy', model: 'gemini-4-neon-high' }],
    discovery: [{ via: 'agy', model: 'gemini-4-neon-high' }],
  });
  for (const host of Object.values(roles.hosts)) assert.deepEqual([host['functional-review'], host['security-review'], host['delivery-review'], host['discovery-review']], ['gemini_4_neon_high', 'gemini_4_neon_high', 'gemini_4_neon_high', 'gemini_4_neon_high']);
  assert.ok(!JSON.stringify(reviewers.roles).includes('sol'));
  assert.equal(typeof runnerFor('codex')?.run, 'function');
});

test('families compare by vendor, whatever CLI, provider prefix or spelling names them', () => {
  assert.equal(canonicalFamily('Claude'), 'anthropic');
  assert.equal(canonicalFamily('gemini'), 'google');
  assert.equal(canonicalFamily('gpt-6-luna'), 'openai');
  assert.equal(canonicalFamily('house'), 'house');
  assert.equal(canonicalFamily(''), null);
  const families = Object.fromEntries(['venice/deepseek-v4-1-flash', 'google/gemini-4-neon-high', 'anthropic/claude-sonnet-5-5', 'openai/gpt-6-luna', 'openrouter/qwen/qwen3-coder', 'mystery/model'].map((model) => [model, opencode.family({ model })]));
  assert.deepEqual(families, { 'venice/deepseek-v4-1-flash': 'deepseek', 'google/gemini-4-neon-high': 'google', 'anthropic/claude-sonnet-5-5': 'anthropic', 'openai/gpt-6-luna': 'openai', 'openrouter/qwen/qwen3-coder': 'alibaba', 'mystery/model': 'opencode' });
  assert.equal(builderFamily(reviewerConfig({ reviewers: { builderFamily: 'Claude' } }), {}), 'anthropic');
  assert.equal(reviewerConfig({}).requireCrossFamily, false);
  assert.equal(reviewerConfig({ reviewers: { requireCrossFamily: 'yes' } }).requireCrossFamily, false, 'only true turns it on');
});

test('requireCrossFamily skips a reviewer of the builder family and records why; without it the reviewer runs marked same-family', () => {
  const root = fixture();
  validatedCandidate(root);
  const roles = { functional: [{ via: 'claude', model: 'claude-opus-5-5' }, { via: 'agy', model: 'gemini-4-neon-high' }] };
  write(root, '.riff-data/config.json', { ...read(root, '.riff-data/config.json'), reviewers: { roles, requireCrossFamily: true } });
  const strict = review(root, '--type', 'functional');
  assert.equal(strict.reviewer.id, 'agy:gemini-4-neon-high@high');
  assert.equal(strict.reviewer.family, 'google');
  assert.equal(strict.reviewer.sameFamily, false);
  assert.deepEqual(strict.reviewer.skipped, [{ id: 'claude:claude-opus-5-5@medium', reason: 'same-family: anthropic' }]);
  assert.deepEqual(read(root, strict.artifact).skipped, [{ profile: 'claude:claude-opus-5-5', reason: 'same-family', detail: 'same-family: anthropic' }]);
  assert.deepEqual(calls(root), ['agy:gemini-4-neon-high prompt-ok'], 'the skipped reviewer is never called');

  write(root, '.riff-data/config.json', { ...read(root, '.riff-data/config.json'), reviewers: { roles } });
  plan(root, {});
  const lenient = runReviewChain({ type: 'functional', prompt: 'Review type: functional', root, config: { reviewers: { roles } }, env: { ...process.env, CLAUDECODE: '1', RIFF_REVIEW_CLAUDE_BIN: path.join(root, '.fixture-home/fake-claude') } });
  assert.equal(lenient.reviewer.family, 'anthropic');
  assert.equal(lenient.reviewer.sameFamily, true);
  // With every reviewer of the builder's family, the strict chain has nothing left to run.
  assert.throws(() => runReviewChain({ type: 'functional', prompt: 'Review type: functional', root, config: { reviewers: { roles: { functional: [roles.functional[0]] }, requireCrossFamily: true } }, env: { ...process.env, CLAUDECODE: '1' } }), /no reviewer in the chain could run: claude:claude-opus-5-5@medium \(same-family: anthropic\)/);
});
