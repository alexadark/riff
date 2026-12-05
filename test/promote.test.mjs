import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { cleanup, fixturePhase, lifecycleFixture, proofFile, roadmapFixture, runCli, runCliFailure, writeJson } from './helpers/cli.mjs';

test.after(cleanup);

test('production promotion requires reviews and incident capture remains append-only and idempotent', () => {
  const root = lifecycleFixture('scratch');
  roadmapFixture(root, []);
  writeFileSync(path.join(root, 'PROJECT.md'), '# Project\nReal production boundaries.\n');
  writeFileSync(path.join(root, 'taste.md'), '# Taste\nPreserve user data.\n');
  execFileSync('git', ['add', '--', 'PROJECT.md', 'ROADMAP.yaml', 'taste.md'], { cwd: root });
  assert.match(runCliFailure(root, 'init', '--project-root', root, '--non-interactive', '--scope', 'production'), /use promote/);
  assert.match(runCliFailure(root, 'promote', '--apply'), /architecture is required/);
  const candidate = execFileSync('git', ['write-tree'], { cwd: root, encoding: 'utf8' }).trim();
  const architecture = proofFile(root, 'architecture', candidate);
  const roadmap = proofFile(root, 'roadmap', candidate);
  const functional = proofFile(root, 'functional', candidate);
  assert.match(runCliFailure(root, 'promote', '--apply', '--architecture', architecture, '--roadmap', roadmap), /functional is required/);
  assert.match(runCli(root, 'promote', '--apply', '--architecture', architecture, '--roadmap', roadmap, '--functional', functional), /Scope promoted/);
  const file = path.join(root, '.riff-codex-state/incident.json');
  writeJson(file, { id: 'incident-1', title: 'Fixture incident', severity: 'low', impact: 'Observed interruption', rootCause: 'Test condition', prevention: 'Regression check' });
  runCli(root, 'incident', 'log', '--evidence', file);
  const before = readFileSync(path.join(root, 'INCIDENTS.md'), 'utf8');
  runCli(root, 'incident', 'log', '--evidence', file);
  assert.equal(readFileSync(path.join(root, 'INCIDENTS.md'), 'utf8'), before);
  assert.match(runCliFailure(root, 'finish', '--check'), /pending project changes/);
  execFileSync('git', ['add', '--', 'INCIDENTS.md'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Production records'], { cwd: root });
  assert.match(runCli(root, 'finish', '--check'), /Ready for explicit Git finalization/);
});

test('promotion refuses unresolved active work and requires a security review for a sensitive project', () => {
  const prepare = (phases) => {
    const root = lifecycleFixture('scratch');
    roadmapFixture(root, phases);
    writeFileSync(path.join(root, 'PROJECT.md'), '# Project\nAccounts sign in with auth and keep user data private.\n');
    writeFileSync(path.join(root, 'taste.md'), '# Taste\nPreserve user data.\n');
    execFileSync('git', ['add', '--', 'PROJECT.md', 'ROADMAP.yaml', 'taste.md'], { cwd: root });
    const candidate = execFileSync('git', ['write-tree'], { cwd: root, encoding: 'utf8' }).trim();
    return { root, candidate, reviews: ['architecture', 'roadmap', 'functional'].flatMap((type) => [`--${type}`, proofFile(root, type, candidate)]) };
  };
  const busy = prepare([fixturePhase('busy')]);
  runCli(busy.root, 'wave', 'activate', 'busy');
  assert.match(runCliFailure(busy.root, 'promote', '--apply', ...busy.reviews), /resolve active work/);
  const sensitive = prepare([]);
  assert.match(runCliFailure(sensitive.root, 'promote', '--apply', ...sensitive.reviews), /security is required/);
  assert.match(runCli(sensitive.root, 'promote', '--apply', ...sensitive.reviews, '--security', proofFile(sensitive.root, 'security', sensitive.candidate)), /Scope promoted/);
});
