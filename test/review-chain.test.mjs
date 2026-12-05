import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { calls, cleanup, cli, fixture, plan, read, record, review, validatedCandidate } from './helpers/reviewers.mjs';

test.after(cleanup);

test('Sol out of quota falls back to DeepSeek through opencode, which records the review', () => {
  const root = fixture();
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
  const recorded = record(root, result.record);
  assert.equal(recorded.status, 0, recorded.text);
  const receipt = read(root, '.riff-data/receipts/a-functional.json');
  assert.equal(receipt.reviewer.id, 'opencode:venice/deepseek-v4-1-flash@default');
  assert.equal(receipt.model, 'opencode:venice/deepseek-v4-1-flash');
});

test('malformed output gets one retry before the next reviewer runs; an opencode error event counts as unavailable; an empty chain is an error', () => {
  const root = fixture();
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
