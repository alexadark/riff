import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { baseEnv, CLI, cleanup, cli, commit, fixture, git, ok, read, write } from './helpers/reviewers.mjs';
import { PERMISSION_KEYS, readRunContract, validateRunContract } from '../riff/lib/run-contract.mjs';

test.after(cleanup);

const CONTRACT = 'docs/specs/run-contract.json';
const phases = ['a', 'b', 'c'];

// A project with three phases built in order; the contract is written by each test.
function project(contract) {
  const root = fixture();
  write(root, 'ROADMAP.yaml', { version: 1, project: { name: 'Fixture' }, phases: phases.map((id, index) => ({ id, title: `Fixture ${id}`, outcome: `${id} works`, priority: 'P2', depends_on: index ? [phases[index - 1]] : [], owns: [`src/${id}`], done_when: [`${id} works`], verify: ['true'] })) });
  git(root, 'add', '--', 'ROADMAP.yaml');
  commit(root, 'Three phases');
  ok(root, 'wave', 'sync');
  if (contract) write(root, CONTRACT, contract);
  return root;
}

const finish = (root, id) => {
  const state = read(root, '.riff-data/state.json');
  state.phases.find((phase) => phase.id === id).status = 'completed';
  state.activeWave = null;
  write(root, '.riff-data/state.json', state);
};

const runAsync = promisify(execFile);
async function cliAsync(root, env, ...args) {
  try {
    const running = runAsync(process.execPath, [CLI, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, ...baseEnv(root), ...env } });
    running.child.stdin.end();
    const { stdout, stderr } = await running;
    return { status: 0, text: `${stdout}${stderr}` };
  } catch (error) { return { status: error.code, text: `${error.stdout ?? ''}${error.stderr ?? ''}` }; }
}

test('the run contract is validated field by field, takes its defaults, and a project without it behaves as before', () => {
  const ids = new Set(phases);
  const valid = { version: 1, accesses: [{ id: 'A-001', phases: ['a'], kind: 'url', url: 'http://127.0.0.1:9/health', purpose: 'Reachable' }] };
  const parsed = validateRunContract(valid, ids);
  assert.equal(parsed.accesses[0].expect_status, 200);
  assert.deepEqual(parsed.permissions, Object.fromEntries(PERMISSION_KEYS.map((key) => [key, true])));
  assert.deepEqual([parsed.on_review_limit, parsed.review_mode, parsed.sensitive_paths, parsed.human_gestures], ['best-attempt', 'blocking', [], []]);
  const access = (fields) => ({ version: 1, accesses: [{ id: 'A-001', phases: ['a'], kind: 'env', name: 'TOKEN', ...fields }] });
  const cases = [
    [{ version: 2 }, /version/],
    [{ version: 1, permissions: { destructive_database_change: true } }, /permissions\.destructive_database_change/],
    [{ version: 1, permissions: { production_deploy: 'yes' } }, /permissions\.production_deploy/],
    [access({ id: 'A-1' }), /accesses\[0\]\.id/],
    [{ version: 1, accesses: [access({}).accesses[0], access({}).accesses[0]] }, /accesses\[1\]\.id.*unique/],
    [access({ phases: ['z'] }), /accesses\[0\]\.phases/],
    [access({ phases: ['*', 'a'] }), /accesses\[0\]\.phases/],
    [access({ kind: 'shell' }), /accesses\[0\]\.kind/],
    [access({ name: undefined }), /accesses\[0\]\.name/],
    [{ version: 1, accesses: [{ id: 'A-001', phases: ['*'], kind: 'command', argv: 'gh auth status' }] }, /accesses\[0\]\.argv/],
    [{ version: 1, accesses: [{ id: 'A-001', phases: ['*'], kind: 'url', url: 'http://127.0.0.1/', expect_status: '200' }] }, /accesses\[0\]\.expect_status/],
    [{ version: 1, on_review_limit: 'retry' }, /on_review_limit/],
    [{ version: 1, review_mode: 'later' }, /review_mode/],
    [{ version: 1, sensitive_paths: 'src' }, /sensitive_paths/],
    [{ version: 1, human_gestures: [{ id: 'G-001', when: 'someday', what: 'Click' }] }, /human_gestures\[0\]\.when/],
    [{ version: 1, permision: {} }, /permision/],
  ];
  for (const [contract, field] of cases) assert.throws(() => validateRunContract(contract, ids), field, JSON.stringify(contract));

  // Without the file: nothing to test, doctor says so, activation and delivery work as before.
  const root = project(null);
  assert.equal(readRunContract(root), null);
  assert.match(ok(root, 'doctor'), /run contract: this project has no run contract/);
  assert.match(ok(root, 'preflight'), /No run contract/);
  assert.equal(JSON.parse(ok(root, 'delivery')).deploy.value, 'ask');
  ok(root, 'delivery', '--deploy', 'standing');
  ok(root, 'wave', 'activate', 'a');
  assert.equal(JSON.parse(ok(root, 'wave', 'context')).runContract, null);

  // An invalid file is refused with the field at fault, by preflight, doctor and activation alike.
  const broken = project({ version: 1, permissions: { drop_tables: true } });
  for (const args of [['preflight'], ['wave', 'activate', 'a']]) {
    const result = cli(broken, {}, ...args);
    assert.notEqual(result.status, 0, result.text);
    assert.match(result.text, /permissions\.drop_tables/);
  }
  assert.match(cli(broken, {}, 'doctor').text, /ERROR run contract: .*permissions\.drop_tables/);
  assert.equal(read(broken, '.riff-data/state.json').runs, undefined);
});

test('preflight tests every access of an unfinished phase, prints one line per access and lists the gestures before launch', async () => {
  const server = createServer((request, response) => { response.statusCode = request.url === '/health' ? 200 : 503; response.end('body'); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const root = project({
      version: 1,
      accesses: [
        { id: 'A-001', phases: ['a'], kind: 'env', name: 'RIFF_FIXTURE_PRESENT', purpose: 'Present' },
        { id: 'A-002', phases: ['b'], kind: 'env', name: 'RIFF_FIXTURE_ABSENT', purpose: 'Absent' },
        { id: 'A-003', phases: ['b'], kind: 'command', argv: [process.execPath, '-e', 'process.exit(0)'] },
        { id: 'A-004', phases: ['b'], kind: 'command', argv: [process.execPath, '-e', 'process.exit(3)'] },
        { id: 'A-005', phases: ['*'], kind: 'command', argv: ['riff-fixture-no-such-binary'] },
        { id: 'A-006', phases: ['c'], kind: 'url', url: `${base}/health` },
        { id: 'A-007', phases: ['c'], kind: 'url', url: `${base}/down` },
        { id: 'A-008', phases: ['c'], kind: 'url', url: `${base}/down`, expect_status: 503 },
        { id: 'A-009', phases: ['c'], kind: 'file', path: 'README.md' },
        { id: 'A-010', phases: ['c'], kind: 'file', path: 'config/missing.json' },
        { id: 'A-011', phases: ['a'], kind: 'env', name: 'RIFF_FIXTURE_FINISHED_PHASE' },
      ],
      human_gestures: [
        { id: 'G-001', when: 'before-launch', what: 'Confirm the provider email', phases: ['b'] },
        { id: 'G-002', when: 'end-of-run', what: 'Check the first invoice', phases: ['c'] },
      ],
    });
    finish(root, 'a');
    const result = await cliAsync(root, { RIFF_FIXTURE_PRESENT: 'set' }, 'preflight');
    assert.notEqual(result.status, 0, result.text);
    const line = (id) => result.text.split('\n').find((row) => row.startsWith(`${id} `)) ?? '';
    for (const id of ['A-003', 'A-006', 'A-008', 'A-009']) assert.match(line(id), / ok\b/, id);
    for (const id of ['A-002', 'A-004', 'A-005', 'A-007', 'A-010']) assert.match(line(id), /missing/, id);
    assert.match(line('A-002'), /RIFF_FIXTURE_ABSENT/);
    assert.match(line('A-007'), /503/);
    assert.equal(line('A-001'), '', 'a finished phase is not tested');
    assert.equal(line('A-011'), '');
    assert.match(result.text, /Confirm the provider email/);
    assert.doesNotMatch(result.text, /Check the first invoice/);

    const passing = project({ version: 1, accesses: [{ id: 'A-001', phases: ['*'], kind: 'url', url: `${base}/health` }] });
    const clean = await cliAsync(passing, {}, 'preflight');
    assert.equal(clean.status, 0, clean.text);
    assert.match(clean.text, /^A-001 url .* ok/m);
  } finally { server.close(); }
});

test('the first activation of a run is refused while any access is missing; later activations test their own phase', () => {
  const root = project({ version: 1, accesses: [
    { id: 'A-001', phases: ['c'], kind: 'env', name: 'RIFF_FIXTURE_THIRD_PHASE', purpose: 'Third phase' },
    { id: 'A-002', phases: ['b'], kind: 'env', name: 'RIFF_FIXTURE_SECOND_PHASE', purpose: 'Second phase' },
  ] });
  const preflight = cli(root, {}, 'preflight');
  const refused = cli(root, {}, 'wave', 'activate', 'a');
  assert.notEqual(refused.status, 0, refused.text);
  assert.match(refused.text, /RIFF_FIXTURE_THIRD_PHASE/);
  const lines = (text) => text.split('\n').filter((row) => /^\s*A-\d{3} /.test(row)).map((row) => row.trim());
  assert.deepEqual(lines(refused.text), lines(preflight.text), 'the same list as preflight');
  const state = read(root, '.riff-data/state.json');
  assert.equal(state.runs, undefined, 'no run opened');
  assert.equal(state.phases.find((phase) => phase.id === 'a').status, 'ready', 'nothing activated');

  const granted = { RIFF_FIXTURE_THIRD_PHASE: 'x', RIFF_FIXTURE_SECOND_PHASE: 'y' };
  assert.equal(cli(root, granted, 'wave', 'activate', 'a').status, 0);
  assert.equal(read(root, '.riff-data/state.json').runs.current.id, 'R-0001');
  finish(root, 'a');
  // The run is open: phase b needs only its own access.
  const own = cli(root, { RIFF_FIXTURE_SECOND_PHASE: 'y' }, 'wave', 'activate', 'b');
  assert.equal(own.status, 0, own.text);
  finish(root, 'b');
  const third = cli(root, { RIFF_FIXTURE_SECOND_PHASE: 'y' }, 'wave', 'activate', 'c');
  assert.notEqual(third.status, 0, third.text);
  assert.match(third.text, /A-001 env RIFF_FIXTURE_THIRD_PHASE: missing/);
  assert.doesNotMatch(third.text, /A-002/);
});

test('permissions default to granted, the contract is the only source for deployment, and the contexts state them', () => {
  const root = project({ version: 1, permissions: { production_deploy: false } });
  const contract = readRunContract(root);
  assert.deepEqual(contract.permissions, { preview_deploy: true, additive_database_change: true, production_deploy: false });
  const policy = JSON.parse(ok(root, 'delivery'));
  assert.deepEqual(Object.fromEntries(Object.entries(policy.permissions).map(([key, value]) => [key, value.value])), contract.permissions);
  assert.equal(policy.deploy.value, 'none');
  assert.match(policy.deploy.source, /run-contract\.json/);
  assert.equal(policy.merge.value, 'standing', 'merge keeps its own setting');
  const refused = cli(root, {}, 'delivery', '--deploy', 'standing');
  assert.notEqual(refused.status, 0);
  assert.match(refused.text, /run-contract\.json/);
  ok(root, 'delivery', '--merge', 'ask');
  assert.equal(JSON.parse(ok(root, 'delivery')).merge.value, 'ask');

  const hook = JSON.parse(ok(root, 'hook', 'session-start')).hookSpecificOutput.additionalContext;
  assert.match(hook, /preview_deploy=granted, additive_database_change=granted, production_deploy=withdrawn/);
  assert.match(hook, /destructive/i);
  const context = JSON.parse(ok(root, 'wave', 'context')).runContract;
  assert.deepEqual(context.permissions, contract.permissions);
  assert.equal(context.on_review_limit, 'best-attempt');
});

test('no credential value reaches an output, the event log or the state', async () => {
  const SECRET = 'riff-planted-credential-7d1e';
  const server = createServer((request, response) => { response.setHeader('x-echo', SECRET); response.statusCode = 200; response.end(`${SECRET} ${request.url}`); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const leak = `console.log(${JSON.stringify(SECRET)}); console.error(${JSON.stringify(SECRET)})`;
    const root = project({ version: 1, accesses: [
      { id: 'A-001', phases: ['a'], kind: 'env', name: 'RIFF_FIXTURE_SECRET' },
      { id: 'A-002', phases: ['a'], kind: 'command', argv: [process.execPath, '-e', `${leak}; process.exit(0)`] },
      { id: 'A-003', phases: ['b'], kind: 'command', argv: [process.execPath, '-e', `${leak}; process.exit(1)`] },
      { id: 'A-004', phases: ['a'], kind: 'url', url: `http://127.0.0.1:${port}/health/${SECRET}?token=${SECRET}` },
      { id: 'A-005', phases: ['b'], kind: 'url', url: `http://127.0.0.1:${port}/health?token=${SECRET}`, expect_status: 204 },
    ] });
    const env = { RIFF_FIXTURE_SECRET: SECRET };
    const outputs = [];
    for (const args of [['preflight'], ['wave', 'activate', 'a'], ['doctor'], ['delivery'], ['wave', 'context'], ['hook', 'session-start']]) {
      outputs.push((await cliAsync(root, env, ...args)).text);
    }
    finish(root, 'a');
    outputs.push((await cliAsync(root, env, 'wave', 'activate', 'b')).text);
    assert.match(outputs[0], /A-004 url http:\/\/127\.0\.0\.1:\d+: ok/, 'the URL is shown without its path or query');
    assert.match(outputs[0], /A-003 command .*: missing/);
    for (const output of outputs) assert.ok(!output.includes(SECRET), output);
    for (const file of ['.riff-data/events.ndjson', '.riff-data/state.json']) {
      assert.ok(existsSync(path.join(root, file)));
      assert.ok(!readFileSync(path.join(root, file), 'utf8').includes(SECRET), file);
    }

    // A URL with user info can't be saved in the contract: refused with the field named, the value never shown.
    const withUserInfo = project({ version: 1, accesses: [
      { id: 'A-001', phases: ['a'], kind: 'env', name: 'RIFF_FIXTURE_SECRET' },
      { id: 'A-002', phases: ['a'], kind: 'url', url: `http://user:${SECRET}@127.0.0.1:${port}/health` },
    ] });
    for (const args of [['preflight'], ['doctor'], ['wave', 'activate', 'a']]) {
      const result = await cliAsync(withUserInfo, env, ...args);
      assert.notEqual(result.status, 0, result.text);
      assert.match(result.text, /accesses\[1\]\.url must not carry user info/, args.join(' '));
      assert.ok(!result.text.includes(SECRET), result.text);
    }
    for (const file of ['.riff-data/events.ndjson', '.riff-data/state.json']) {
      assert.ok(existsSync(path.join(withUserInfo, file)));
      assert.ok(!readFileSync(path.join(withUserInfo, file), 'utf8').includes(SECRET), file);
    }
    assert.equal(read(withUserInfo, '.riff-data/state.json').runs, undefined);
  } finally { server.close(); }
});
