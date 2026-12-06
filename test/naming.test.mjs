import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OLD_NAME = /riff[-_ ]?codex/i;

// The only places the old name may stay: the code that moves old installations and its tests, the planning
// documents this repository keeps as history, and this checkout's own installation, which `riff relink` moves.
const ALLOWED = [
  /^riff\/lib\/install\/migrate\.mjs$/,
  /^test\/(install|install-version|relink|naming)\.test\.mjs$/,
  /^(PROJECT\.md|taste\.md)$/,
  /^docs\/(specs|plans|diagrams)\//,
  /^docs\/(phase-[^/]+|plan-riff-claude-[^/]+|agnostic-riff-plan)\.md$/,
  /^handoffs\//,
  /^\.riff-codex$/,
  /^\.agents\/skills\/riff-codex-[^/]+$/,
  /^\.codex\/hooks\.json$/,
];

test('the old name stays only in migration code, its tests, planning documents and this checkout\'s installation', () => {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
  const offending = files.filter((file) => {
    if (ALLOWED.some((pattern) => pattern.test(file))) return false;
    if (OLD_NAME.test(file)) return true;
    const full = path.join(ROOT, file);
    try { if (!lstatSync(full).isFile()) return false; } catch { return false; }
    return OLD_NAME.test(readFileSync(full, 'utf8'));
  });
  assert.deepEqual(offending, []);
});
