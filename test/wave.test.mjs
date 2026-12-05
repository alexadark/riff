import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { baseState, cleanup, CLI, fixture, fixturePhase, gitCommit, improvementPass, invokeHook, lifecycleFixture, linkedWorktree, proofFile, roadmapFixture, runCli, runCliFailure, writeJson } from './helpers/cli.mjs';

test.after(cleanup);

test('synchronizes Codex and Claude roadmap formats without rewriting either file', () => {
  const cases = [
    {
      format: 'codex',
      roadmap: '# preserve codex comment\nversion: 1\nproject:\n  name: Codex\n  objective: Ship\nunknown_root: yes\nphases:\n  - id: build\n    title: Build\n    outcome: Works\n    priority: P1\n    status: ready\n    depends_on: []\n    custom_phase: keep\n',
      expected: [{ id: 'build', status: 'ready', depends_on: [] }],
    },
    {
      format: 'claude',
      roadmap: '# preserve claude comment\nname: Claude\nunknown_root: yes\nphase-alpha:\n  name: Alpha\n  description: Existing result\n  status: skipped\n  custom_phase: keep\nphase-beta:\n  title: Beta\n  goal: Next result\n  status: todo\n  depends_on: [phase-alpha]\n',
      expected: [
        { id: 'alpha', status: 'skipped', depends_on: [] },
        { id: 'beta', status: 'ready', depends_on: ['alpha'] },
      ],
    },
  ];

  for (const entry of cases) {
    const root = fixture();
    runCli(root, 'init', '--project-root', root, '--non-interactive');
    writeFileSync(path.join(root, 'ROADMAP.yaml'), entry.roadmap);
    runCli(root, 'wave', 'sync');
    assert.equal(readFileSync(path.join(root, 'ROADMAP.yaml'), 'utf8'), entry.roadmap);
    const state = JSON.parse(readFileSync(path.join(root, '.riff-codex-state', 'state.json'), 'utf8'));
    assert.equal(state.roadmap.format, entry.format);
    assert.deepEqual(state.phases.map(({ id, status, depends_on }) => ({ id, status, depends_on })), entry.expected);
  }
});

test('batch workers commit in their own worktrees while phases are active, and doctor flags a copied state', () => {
  const root = lifecycleFixture();
  roadmapFixture(root, [{ ...fixturePhase('phase-a'), owns: ['a'] }, { ...fixturePhase('phase-b'), owns: ['b'] }]);
  runCli(root, 'wave', 'activate', 'phase-a');
  runCli(root, 'wave', 'activate', 'phase-b');
  for (const [id, dir] of [['phase-a', 'a'], ['phase-b', 'b']]) {
    const worker = linkedWorktree(root, `worker-${dir}`);
    mkdirSync(path.join(worker, dir));
    writeFileSync(path.join(worker, dir, 'index.txt'), `${id}\n`);
    execFileSync('git', ['add', '--', dir], { cwd: worker });
    const commit = gitCommit(worker, '-m', `Build ${id}`);
    assert.equal(commit.status, 0, commit.stderr);
  }
  execFileSync('git', ['merge', '--no-commit', '--no-ff', '-q', 'worker-a', 'worker-b'], { cwd: root });
  assert.ok(existsSync(path.join(root, 'a', 'index.txt')) && existsSync(path.join(root, 'b', 'index.txt')), 'both worker branches integrate into one candidate');
  assert.doesNotMatch(runCli(root, 'doctor'), /worktree state/);

  const copied = linkedWorktree(root, 'copied');
  const stateDir = readdirSync(root).find((name) => ['.riff-data', '.riff-codex-state'].includes(name) && !lstatSync(path.join(root, name)).isSymbolicLink());
  mkdirSync(path.join(copied, '.riff-data'));
  writeFileSync(path.join(copied, '.riff-data', 'state.json'), readFileSync(path.join(root, stateDir, 'state.json')));
  assert.match(runCli(root, 'doctor'), /linked worktree .*copied holds RIFF state with active phase phase-a, phase-b/);
});

test('loop mode follows dependencies by priority and permits only hard blocker kinds', () => {
  const root = fixture();
  runCli(root, 'init', '--project-root', root, '--non-interactive');
  const phase = (id, priority, status = 'ready', depends_on = []) => ({
    id,
    title: id,
    outcome: id,
    demo: '',
    priority,
    depends_on,
    blocking_edges: [],
    risks: [],
    sensitive: false,
    status,
    commit: null,
    attempts: 0,
    reason: null,
    blockerKind: null,
  });
  writeJson(path.join(root, '.riff-codex-state', 'state.json'), baseState([
    phase('low-ready', 'P2'),
    phase('blocked-p0', 'P0', 'ready', ['dependency']),
    phase('high-ready', 'P1', 'ready', ['completed-dependency']),
    phase('dependency', 'P3'),
    phase('completed-dependency', 'P3', 'completed'),
  ]));

  assert.equal(JSON.parse(runCli(root, 'wave', 'select')).id, 'high-ready');
  runCli(root, 'wave', 'activate', 'high-ready');
  assert.match(
    runCliFailure(root, 'wave', 'await', 'high-ready', '--reason', 'Need a product decision'),
    /loop mode may stop only with --kind/,
  );
  assert.match(
    runCliFailure(root, 'wave', 'park', 'high-ready', '--kind', 'validation-failure', '--reason', 'No evidence'),
    /requires a recorded failed validation or review/,
  );

  // A stop with a kind sets the phase aside for the run; nothing depends on this one.
  assert.equal(runCli(root, 'wave', 'await', 'high-ready', '--kind', 'credentials-or-access', '--reason', 'Production token is missing'), 'high-ready is awaiting_human and set aside for this run. riff next goes on with the other ready phases.\n');
  let state = JSON.parse(readFileSync(path.join(root, '.riff-codex-state', 'state.json'), 'utf8'));
  assert.deepEqual(state.humanAction, {
    phase: 'high-ready',
    status: 'awaiting_human',
    kind: 'credentials-or-access',
    reason: 'Production token is missing',
  });

  runCli(root, 'wave', 'resume', 'high-ready', '--reason', 'Production token is available');
  state = JSON.parse(readFileSync(path.join(root, '.riff-codex-state', 'state.json'), 'utf8'));
  assert.equal(state.phases.find((item) => item.id === 'high-ready').status, 'active');
  assert.equal(state.phases.find((item) => item.id === 'high-ready').blockerKind, null);
  assert.equal(state.humanAction, null);

  writeJson(path.join(root, '.riff-codex-state', 'state.json'), baseState([
    phase('cycle-a', 'P1', 'ready', ['cycle-b']),
    phase('cycle-b', 'P1', 'ready', ['cycle-a']),
  ]));
  assert.match(runCliFailure(root, 'wave', 'select'), /dependency cycle detected/);
});

test('guided mode preserves product decision handoffs without blocker kinds', () => {
  const root = fixture();
  runCli(root, 'init', '--project-root', root, '--non-interactive', '--autonomy', 'guided');
  const config = JSON.parse(readFileSync(path.join(root, '.riff-codex-state', 'config.json'), 'utf8'));
  assert.equal(config.preferences.autonomy, 'guided');
  const active = {
    id: 'guided-phase',
    title: 'Guided phase',
    outcome: 'Confirm a product choice',
    demo: '',
    priority: 'P1',
    depends_on: [],
    blocking_edges: [],
    risks: [],
    sensitive: false,
    status: 'active',
    commit: null,
    attempts: 0,
    reason: null,
  };
  writeJson(path.join(root, '.riff-codex-state', 'state.json'), {
    ...baseState([active]),
    activeWave: { phase: active.id, startedAt: '2026-01-01T00:00:00.000Z', checkpointAt: '2026-01-01T00:00:00.000Z' },
  });

  assert.equal(runCli(root, 'wave', 'await', active.id, '--reason', 'Choose the product direction'), 'guided-phase is awaiting_human.\n');
  const state = JSON.parse(readFileSync(path.join(root, '.riff-codex-state', 'state.json'), 'utf8'));
  assert.equal(state.phases[0].status, 'awaiting_human');
  assert.equal(state.humanAction.kind, null);
  assert.equal(state.humanAction.reason, 'Choose the product direction');
});

test('phase completion requires executed scoped validation and intact independent review evidence', () => {
  const root = lifecycleFixture();
  roadmapFixture(root, [fixturePhase('a'), fixturePhase('b', 'P2', ['a'])]);
  runCli(root, 'wave', 'activate', 'a');
  assert.match(runCliFailure(root, 'wave', 'complete', 'b', '--commit', 'HEAD'), /active with completed dependencies/);
  assert.match(runCliFailure(root, 'wave', 'complete', 'a', '--commit', 'HEAD'), /executed validation/);
  runCli(root, 'wave', 'validate', 'a', '--status', 'pass', '--command', 'not-executed', '--summary', 'Declaration');
  assert.match(runCliFailure(root, 'wave', 'complete', 'a', '--commit', 'HEAD'), /executed validation/);
  execFileSync('git', ['add', '--', 'ROADMAP.yaml'], { cwd: root });
  assert.match(runCliFailure(root, 'wave', 'validate', 'a', '--run', '--command', '["node","-e","process.exit(1)"]', '--paths', '["ROADMAP.yaml"]'), /Validation fail/);
  assert.match(runCliFailure(root, 'wave', 'review', 'a', '--type', 'functional', '--status', 'pass', '--summary', 'Review'), /executed validation/);
  assert.match(runCliFailure(root, 'wave', 'validate', 'a', '--run', '--command', '["node","-e","process.exit(0)"]', '--paths', '["README.md"]'), /exceeds declared scope/);
  const result = runCli(root, 'wave', 'validate', 'a', '--run', '--command', JSON.stringify(['node', '-e', 'console.log("observed pass")']), '--paths', '["ROADMAP.yaml"]');
  assert.match(result, /Report: .*report.html/);
  const candidate = execFileSync('git', ['write-tree'], { cwd: root, encoding: 'utf8' }).trim();
  assert.match(runCliFailure(root, 'wave', 'validate', 'a', '--run', '--command', 'bad-json'), /JSON|Unexpected token/);
  const proof = proofFile(root, 'functional', candidate);
  const validProof = readFileSync(proof, 'utf8');
  writeJson(proof, { ...JSON.parse(validProof), reviewer: { id: true, independent: true } });
  assert.match(runCliFailure(root, 'wave', 'review', 'a', '--type', 'functional', '--status', 'pass', '--summary', 'Invalid identity', '--evidence', proof), /review artifact needs/);
  writeFileSync(proof, validProof);
  const reportPath = result.split('Report: ')[1].trim();
  const reportBytes = readFileSync(reportPath);
  writeFileSync(reportPath, 'changed report');
  assert.match(runCliFailure(root, 'wave', 'review', 'a', '--type', 'functional', '--status', 'pass', '--summary', 'Report changed', '--evidence', proof), /report is missing or changed/);
  writeFileSync(reportPath, reportBytes);
  runCli(root, 'wave', 'review', 'a', '--type', 'functional', '--status', 'pass', '--summary', 'Reviewed behavior', '--evidence', proof);
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Verified phase'], { cwd: root });
  assert.match(runCli(root, 'wave', 'complete', 'a', '--commit', 'HEAD'), /a completed/);
  assert.match(runCli(root, 'wave', 'complete', 'a', '--commit', 'HEAD'), /already completed/);
  assert.equal(JSON.parse(runCli(root, 'wave', 'select')).id, 'b');
});

test('state synchronization, locking and displayed priorities preserve lifecycle invariants', () => {
  const root = lifecycleFixture();
  const phases = [fixturePhase('low', 'P3'), fixturePhase('urgent', 'P0')];
  roadmapFixture(root, phases);
  assert.equal(JSON.parse(runCli(root, 'wave', 'select')).id, 'urgent');
  assert.match(runCli(root, 'status'), /Next: urgent/);
  const lock = path.join(root, '.riff-codex-state/write.lock');
  writeJson(lock, { pid: process.pid });
  assert.match(runCliFailure(root, 'wave', 'sync'), /busy/);
  rmSync(lock);
  for (const file of [path.join(root, '.git/riff-codex-install.lock'), path.join(root, '.home/.config/riff-dashboard/registry.json.lock')]) {
    writeJson(file, { pid: process.pid });
    assert.match(runCliFailure(root, 'resync'), /busy/);
    rmSync(file);
  }
  runCli(root, 'wave', 'activate', 'urgent');
  writeJson(path.join(root, 'ROADMAP.yaml'), { version: 1, project: {}, phases: [phases[0]] });
  assert.match(runCliFailure(root, 'wave', 'sync'), /cannot remove referenced phase urgent/);
  assert.match(runCli(root, 'status'), /Active: urgent/);
  writeJson(path.join(root, 'ROADMAP.yaml'), { version: 1, project: {}, phases: [fixturePhase('../../outside')] });
  assert.match(runCliFailure(root, 'wave', 'sync'), /invalid phase id/);
});

test('resume reconciles an interrupted verified commit once and preserves dirty work', () => {
  const root = lifecycleFixture();
  roadmapFixture(root, [fixturePhase('recover')]);
  runCli(root, 'wave', 'activate', 'recover');
  execFileSync('git', ['add', '--', 'ROADMAP.yaml'], { cwd: root });
  runCli(root, 'wave', 'validate', 'recover', '--run', '--command', '["node","-e","process.exit(0)"]', '--paths', '["ROADMAP.yaml"]');
  const candidate = execFileSync('git', ['write-tree'], { cwd: root, encoding: 'utf8' }).trim();
  runCli(root, 'wave', 'review', 'recover', '--type', 'functional', '--status', 'pass', '--summary', 'Observed fixture', '--evidence', proofFile(root, 'functional', candidate));
  improvementPass(root, 'recover');
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Interrupted delivery'], { cwd: root });
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
  const readState = () => JSON.parse(readFileSync(path.join(root, '.riff-codex-state/state.json')));
  writeFileSync(path.join(root, 'README.md'), 'unfinished work\n');
  assert.match(runCli(root, 'wave', 'resume'), /preserved working tree/);
  assert.equal(readState().phases[0].status, 'active');
  assert.equal(readFileSync(path.join(root, 'README.md'), 'utf8'), 'unfinished work\n');
  writeFileSync(path.join(root, 'README.md'), '# Fixture\n');
  const report = path.join(root, readState().phases[0].validation.verification.path);
  const bytes = readFileSync(report);
  writeFileSync(report, 'tampered');
  assert.match(runCli(root, 'wave', 'resume'), /report is missing or changed/);
  assert.equal(readState().phases[0].status, 'active');
  writeFileSync(report, bytes);
  assert.match(runCli(root, 'wave', 'resume'), /recover completed/);
  assert.match(runCli(root, 'wave', 'resume'), /Roadmap complete/);
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }), commit);
});

test('legacy smoke requirement uses existing journey evidence instead of accepting command-only checks', () => {
  const root = lifecycleFixture();
  roadmapFixture(root, [{ ...fixturePhase('smoke'), smoke_test: true }]);
  runCli(root, 'wave', 'activate', 'smoke');
  execFileSync('git', ['add', '--', 'ROADMAP.yaml'], { cwd: root });
  const args = ['wave', 'validate', 'smoke', '--run', '--command', '["node","-e","process.exit(0)"]', '--paths', '["ROADMAP.yaml"]'];
  assert.match(runCliFailure(root, ...args), /Validation fail/);
  const candidate = execFileSync('git', ['write-tree'], { cwd: root, encoding: 'utf8' }).trim();
  const evidence = path.join(root, '.riff-codex-state/smoke.json');
  writeJson(evidence, { version: 1, candidate, steps: [{ name: 'Essential journey', kind: 'browser', status: 'pass', observed: 'Confirmation visible after submitting', url: 'http://localhost:3000' }] });
  assert.match(runCli(root, ...args, '--verification', evidence), /Validation pass/);
});

test('observation decisions persist, reject stale reviews and reopen on a new occurrence without changing gates', () => {
  const root = lifecycleFixture();
  const stateFile = path.join(root, '.riff-codex-state/state.json');
  const state = JSON.parse(readFileSync(stateFile));
  state.securityFindings = [{ kind: 'orphan_file', severity: 'LOW', summary: 'Diagnostic', reviewedAt: '2026-09-14' }];
  state.humanAction = { reason: 'Unrelated blocker' };
  writeJson(stateFile, state);
  const finding = JSON.parse(runCli(root, 'observations', 'list'))[0];
  const args = ['observations', 'review', '--id', finding.id, '--revision', finding.revision];
  assert.match(runCliFailure(root, ...args, '--status', 'resolved', '--note', ''), /reason/);
  runCli(root, ...args, '--status', 'false_positive', '--note', 'Executed diagnostic, not an application module');
  assert.equal(JSON.parse(runCli(root, 'observations', 'list'))[0].status, 'false_positive');
  const saved = JSON.parse(readFileSync(stateFile));
  assert.deepEqual(saved.humanAction, state.humanAction);
  assert.equal(saved.observationHistory.length, 1);
  saved.securityFindings.push({ ...state.securityFindings[0], reviewedAt: '2026-09-15' });
  writeJson(stateFile, saved);
  assert.equal(JSON.parse(runCli(root, 'observations', 'list'))[0].status, 'pending');
  assert.match(runCliFailure(root, ...args, '--status', 'resolved', '--note', 'Old review'), /changed; reload/);
});

test('activation refuses unready phases and a second active phase', () => {
  const root = lifecycleFixture();
  roadmapFixture(root, [fixturePhase('a', 'P1'), fixturePhase('b', 'P1', ['a']), fixturePhase('c', 'P2')]);
  assert.match(runCliFailure(root, 'wave', 'activate', 'b'), /b is not ready/);
  runCli(root, 'wave', 'activate', 'a');
  assert.match(runCliFailure(root, 'wave', 'activate', 'c'), /a is active; resume or park it first/);
});

test('completion rejects missing security receipts, stale receipts and passing reviews with blocking findings', () => {
  const root = lifecycleFixture();
  roadmapFixture(root, [{ ...fixturePhase('s', 'P1'), sensitive: true }]);
  runCli(root, 'wave', 'activate', 's');
  const stage = (text) => {
    writeFileSync(path.join(root, 'README.md'), text);
    execFileSync('git', ['add', '--', 'README.md'], { cwd: root });
    runCli(root, 'wave', 'validate', 's', '--run', '--command', '["node","-e","process.exit(0)"]', '--paths', '["README.md"]');
    return execFileSync('git', ['write-tree'], { cwd: root, encoding: 'utf8' }).trim();
  };
  const review = (type, candidate) => runCli(root, 'wave', 'review', 's', '--type', type, '--status', 'pass', '--summary', `${type} review`, '--evidence', proofFile(root, type, candidate));
  const commit = (message, ...flags) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', message, ...flags], { cwd: root, stdio: 'pipe' });
  const blockedCommit = (message, reason) => {
    assert.throws(() => commit(message), reason);
    commit(message, '--no-verify');
  };
  const first = stage('# Fixture\nfirst candidate\n');
  const blocking = proofFile(root, 'security', first);
  writeJson(blocking, { ...JSON.parse(readFileSync(blocking, 'utf8')), findings: [{ severity: 'HIGH', summary: 'Synthetic blocking finding' }] });
  assert.match(runCliFailure(root, 'wave', 'review', 's', '--type', 'security', '--status', 'pass', '--summary', 'Blocked', '--evidence', blocking), /passing review cannot contain blocking findings/);
  review('functional', first);
  blockedCommit('Functional only', /sensitive wave needs a fresh passing security receipt/);
  assert.match(runCliFailure(root, 'wave', 'complete', 's', '--commit', 'HEAD'), /security receipt/);
  review('security', first);
  const second = stage('# Fixture\nsecond candidate\n');
  assert.notEqual(second, first);
  blockedCommit('Changed after review', /fresh passing functional review receipt/);
  assert.match(runCliFailure(root, 'wave', 'complete', 's', '--commit', 'HEAD'), /functional receipt/);
  review('functional', second);
  review('security', second);
  improvementPass(root, 's');
  assert.match(runCli(root, 'wave', 'complete', 's', '--commit', 'HEAD'), /s completed/);
});

test('phases with disjoint owns are built and completed together on one candidate', () => {
  const root = lifecycleFixture();
  const owned = (id, priority, owns) => ({ ...fixturePhase(id, priority), ...(owns ? { owns } : {}) });
  roadmapFixture(root, [owned('a', 'P1', ['src/a']), owned('b', 'P2', ['src/b/']), owned('c', 'P2', ['src/a/x']), owned('d', 'P2')]);
  assert.deepEqual(JSON.parse(runCli(root, 'wave', 'select', '--parallel')).map((phase) => phase.id), ['a', 'b']);
  runCli(root, 'wave', 'activate', 'a');
  runCli(root, 'wave', 'activate', 'b');
  assert.match(runCliFailure(root, 'wave', 'activate', 'c'), /resume or park it first/);
  assert.match(runCliFailure(root, 'wave', 'activate', 'd'), /resume or park it first/);
  const stateFile = path.join(root, '.riff-codex-state', 'state.json');
  assert.deepEqual(JSON.parse(readFileSync(stateFile, 'utf8')).activeWave.batch, ['a', 'b']);
  // A hook finding goes to the batch phase that owns the file, not to the lead phase.
  mkdirSync(path.join(root, 'src/b'), { recursive: true });
  writeFileSync(path.join(root, 'src/b/later.js'), '// TODO tidy\n');
  invokeHook(root, 'post-tool', { file_path: 'src/b/later.js' }, 'Write');
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).securityFindings.at(-1).phase, 'b');
  for (const file of ['src/a/one.txt', 'src/b/two.txt']) { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), 'feature\n'); }
  execFileSync('git', ['add', '--', 'src'], { cwd: root });
  for (const id of ['a', 'b']) runCli(root, 'wave', 'validate', id, '--run', '--command', '["node","-e","process.exit(0)"]', '--paths', '["src"]');
  assert.match(runCliFailure(root, 'review', 'run', '--type', 'functional'), /several phases are active \(a, b\)/);
  const candidate = execFileSync('git', ['write-tree'], { cwd: root, encoding: 'utf8' }).trim();
  for (const id of ['a', 'b']) runCli(root, 'wave', 'review', id, '--type', 'functional', '--status', 'pass', '--summary', `Phase ${id} works`, '--evidence', proofFile(root, 'functional', candidate));
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Phases a and b'], { cwd: root });
  assert.match(runCli(root, 'wave', 'complete', 'a', '--commit', 'HEAD'), /a completed/);
  assert.deepEqual(JSON.parse(readFileSync(stateFile, 'utf8')).activeWave.phase, 'b');
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).activeWave.batch, undefined);
  assert.match(runCli(root, 'wave', 'complete', 'b', '--commit', 'HEAD'), /b completed/);
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).activeWave, null);
  assert.deepEqual(JSON.parse(runCli(root, 'wave', 'select', '--parallel')).map((phase) => phase.id), ['c']);
});

test('improvement pass caps proposals, skips duplicates, feeds the idea box and never blocks on decisions', () => {
  const root = lifecycleFixture();
  roadmapFixture(root, [fixturePhase('a', 'P1'), fixturePhase('b', 'P2')]);
  assert.match(runCliFailure(root, 'improve', 'record', '--phase', 'a', '--file', '.riff-codex-state/none.json'), /must be active/);
  runCli(root, 'wave', 'activate', 'a');
  const proposal = (target, title, extra = {}) => ({ target, title, what_happened: 'Observed during the fixture', proposal: 'Do the simpler thing', impact: 'medium', ...extra });
  const rejectedPass = (proposals) => {
    writeJson(path.join(root, '.riff-codex-state/rejected.json'), proposals);
    return runCliFailure(root, 'improve', 'record', '--phase', 'a', '--file', '.riff-codex-state/rejected.json');
  };
  assert.match(rejectedPass([1, 2, 3, 4].map((n) => proposal('project', `Idea ${n}`))), /at most 3/);
  assert.match(rejectedPass([{ target: 'riff', title: 'No detail' }]), /what_happened is required/);
  const first = improvementPass(root, 'a', [
    proposal('project', 'Cache the search results', { suggested_phase: 'b' }),
    proposal('riff', 'Explain wave retry in the skill', { area: 'skill' }),
  ]);
  assert.match(first, /2 new, 0 duplicate/);
  const repeat = improvementPass(root, 'a', [proposal('project', 'cache the  search results!'), proposal('riff', 'Explain wave retry in the skill')]);
  assert.match(repeat, /0 new, 2 duplicate/);
  const projectItems = JSON.parse(runCli(root, 'improve', 'list'));
  assert.equal(projectItems.length, 1);
  assert.equal(projectItems[0].suggested_phase, 'b');
  assert.equal(projectItems[0].status, 'proposed');
  const ideas = JSON.parse(runCli(root, 'improve', 'list', '--target', 'riff'));
  assert.deepEqual(ideas.map((idea) => [idea.project, idea.phase, idea.area, idea.impact]), [['Fixture', 'a', 'skill', 'MEDIUM']]);
  assert.equal(readFileSync(path.join(root, '.home', 'ideas.ndjson'), 'utf8').trim().split('\n').length, 1);
  assert.match(runCli(root, 'improve', 'decide', '--id', projectItems[0].id, '--status', 'dismissed', '--note', 'Not needed'), /dismissed/);
  assert.equal(JSON.parse(runCli(root, 'improve', 'list'))[0].status, 'dismissed');
  assert.match(runCliFailure(root, 'improve', 'decide', '--id', projectItems[0].id, '--status', 'applied'), /taken or dismissed/);
});

test('phase done_when and verify reach wave context and doctor flags phases without them', () => {
  const root = lifecycleFixture();
  roadmapFixture(root, [
    { ...fixturePhase('specified', 'P1'), done_when: ['A visitor can filter products by size', ' '], verify: ['npm test -- filters', 'Filter by size in a real browser at 375px'] },
    fixturePhase('vague', 'P2'),
  ]);
  const context = JSON.parse(runCli(root, 'wave', 'context', 'specified'));
  assert.deepEqual(context.phase.done_when, ['A visitor can filter products by size']);
  assert.deepEqual(context.phase.verify, ['npm test -- filters', 'Filter by size in a real browser at 375px']);
  assert.equal(context.phase.improvementPassRecorded, false);
  assert.deepEqual(JSON.parse(runCli(root, 'wave', 'context', 'vague')).phase.done_when, []);
  const doctor = spawnSync(process.execPath, [CLI, 'doctor'], { cwd: root, encoding: 'utf8', env: { ...process.env, HOME: path.join(root, '.home') } });
  assert.match(doctor.stdout, /WARN  phase contracts: vague lack done_when or verify/);
  assert.doesNotMatch(doctor.stdout, /specified lack/);
});
