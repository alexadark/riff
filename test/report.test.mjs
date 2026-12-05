import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { cleanup, lifecycleFixture, runCli, runCliFailure, writeJson } from './helpers/cli.mjs';

test.after(cleanup);

test('verification report embeds real image bytes, escapes content and rejects stale or missing evidence', () => {
  const root = lifecycleFixture();
  const candidate = execFileSync('git', ['write-tree'], { cwd: root, encoding: 'utf8' }).trim();
  const image = path.join(root, '.riff-codex-state/screen.png');
  writeFileSync(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4E8AAAAASUVORK5CYII=', 'base64'));
  const file = path.join(root, '.riff-codex-state/verification.json');
  const manifest = { version: 1, candidate, title: 'Report <script>alert(1)</script>', steps: [{ name: 'Visual example', status: 'pass', observed: 'Fixture image attached', screenshot: image, viewport: '320 × 600' }, { name: 'External check', status: 'unverified', observed: 'Access unavailable' }] };
  writeJson(file, manifest);
  const output = runCli(root, 'report', '--evidence', file);
  assert.match(output, /UNVERIFIED/);
  const html = readFileSync(output.split('\n')[0], 'utf8');
  assert.match(html, /data:image\/png;base64/);
  assert.match(html, /1 unverified/);
  assert.equal(html.includes('<script>alert'), false);
  writeJson(file, { ...manifest, candidate: 'stale' });
  assert.match(runCliFailure(root, 'report', '--evidence', file), /current candidate/);
  writeJson(file, { ...manifest, steps: [{ ...manifest.steps[0], screenshot: 'missing.png' }] });
  assert.match(runCliFailure(root, 'report', '--evidence', file), /ENOENT/);
});
