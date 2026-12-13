import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { connect, createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { dashboardRoadmap, groupFindings, portAvailable } from '../riff/lib/dashboard.mjs';
import { PLUGIN_ROOT, fixture, runCli } from './helpers/cli.mjs';

test('silent listeners keep their port and are not mistaken for stopped dashboards', async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  try { assert.equal(await portAvailable(port), false); }
  finally { await new Promise((resolve) => server.close(resolve)); }
  assert.equal(await portAvailable(port), true);
});

test('a listener on the loopback address only still owns its port', async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen({ port: 0, host: '127.0.0.1' }, resolve));
  const port = server.address().port;
  try { assert.equal(await portAvailable(port), false); }
  finally { await new Promise((resolve) => server.close(resolve)); }
});

test('repeated findings merge before display limits without hiding severity or distinct phases', () => {
  const issue = { kind: 'secret', summary: 'Credential in config', affected: 'Service', phase: 'one', severity: 'HIGH', reviewedAt: '2026-09-13' };
  const input = [issue, { ...issue, severity: 'LOW', reviewedAt: '2026-09-14' }, { ...issue, phase: 'two' }];
  const grouped = groupFindings(input);
  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].severity, 'HIGH');
  assert.equal(grouped[0].occurrences, 2);
  assert.equal(grouped[0].firstSeen, '2026-09-13');
  assert.equal(grouped[0].lastSeen, '2026-09-14');
  assert.equal(input[0].occurrences, undefined);
});

test('code heuristics are observations while security and severe findings remain security findings', () => {
  const grouped = groupFindings([
    { kind: 'orphan_file', severity: 'LOW', summary: 'Diagnostic script' },
    { kind: 'route_auth', severity: 'MEDIUM', summary: 'Authentication decision' },
    { kind: 'orphan_file', severity: 'HIGH', summary: 'Escalated finding' },
  ]);
  assert.deepEqual(grouped.map((finding) => finding.category), ['code', 'security', 'security']);
});

// Roadmaps in both supported formats: the canonical `phases:` list (with and without version/project)
// and the original framework's root `phase-*` entries.
const ROADMAPS = {
  canonical: {
    roadmap: {
      version: 1,
      project: { name: 'Shop' },
      phases: [
        { id: '1', slug: 'catalog-page', title: 'Catalog', outcome: 'Browse', priority: 'P1', status: 'ready' },
        { id: '2-design', title: 'Design', description: 'Description first', outcome: 'Doing', priority: 'high', status: 'ready', depends_on: ['1'] },
        { id: '3', title: 'Blocked one', outcome: 'Waits', priority: 'P0', status: 'ready', depends_on: ['2-design'] },
        { id: '4', title: 'Ready', outcome: 'Todo', priority: 'P2', status: 'ready' },
        { id: 'legacy-skip', title: 'Skipped', outcome: 'Dropped', priority: 'P3', status: 'skipped' },
      ],
    },
    state: { 1: 'completed', '2-design': 'active', 3: 'parked', 4: 'ready' },
    folders: [],
  },
  rootEntries: {
    roadmap: {
      name: 'Legacy',
      description: 'Old style',
      'phase-10': { title: 'Ten', status: 'wip', priority: 'low' },
      'phase-2': { name: 'Two', status: 'shipped', depends_on: ['phase-1'] },
      'phase-1': { slug: 'first', title: 'One', status: 'done', rationale: 'Why' },
      'phase-3': { status: 'pending', goal: 'Goal three', depends_on: ['2'] },
    },
    folders: ['.planning/phases/3-third-step', '.planning/phases/2-second'],
  },
  plainList: {
    roadmap: {
      name: 'Plain',
      phases: [
        { id: 'a', slug: 'alpha', title: 'Alpha', status: 'todo' },
        { id: 'b', title: 'Beta', status: 'blocked', depends_on: ['a'], demo: 'Shown' },
      ],
    },
    folders: [],
  },
};

// What the dashboard's former parser (riff/dashboard/parsers/roadmap.ts) returned for each roadmap above,
// recorded before it was removed: [id, slug, title, status, priority, description, depends_on].
const SHOWN_BEFORE = {
  canonical: { name: 'Shop', description: '', phases: [
    ['1', 'catalog-page', 'Catalog', 'done', 'P1', 'Browse', []],
    ['2-design', 'design', 'Design', 'in-progress', 'P1', 'Description first', ['1']],
    ['3', 'blocked-one', 'Blocked one', 'blocked', 'P0', 'Waits', ['2-design']],
    ['4', 'ready', 'Ready', 'todo', 'P2', 'Todo', []],
    ['legacy-skip', 'skipped', 'Skipped', 'skipped', 'P3', 'Dropped', []],
  ] },
  rootEntries: { name: 'Legacy', description: 'Old style', phases: [
    ['1', 'first', 'One', 'done', null, 'Why', []],
    ['2', 'second', 'Two', 'done', null, '', ['1']],
    ['3', 'third-step', 'Third Step', 'todo', null, 'Goal three', ['2']],
    ['10', 'ten', 'Ten', 'in-progress', 'P3', '', []],
  ] },
  plainList: { name: 'Plain', description: '', phases: [
    ['a', 'alpha', 'Alpha', 'todo', null, '', []],
    ['b', 'beta', 'Beta', 'blocked', null, 'Shown', ['a']],
  ] },
};

const scratch = [];
after(() => { while (scratch.length) rmSync(scratch.pop(), { recursive: true, force: true }); });

function roadmapProject(name, { withState = true } = {}) {
  const spec = ROADMAPS[name];
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), `riff-dashboard-${name}-`)));
  scratch.push(root);
  writeFileSync(path.join(root, 'ROADMAP.yaml'), `${JSON.stringify(spec.roadmap, null, 2)}\n`);
  for (const folder of spec.folders) mkdirSync(path.join(root, folder), { recursive: true });
  if (withState && spec.state) {
    const phases = spec.roadmap.phases.filter((phase) => spec.state[phase.id]).map((phase) => ({ ...phase, status: spec.state[phase.id] }));
    mkdirSync(path.join(root, '.riff-data'), { recursive: true });
    writeFileSync(path.join(root, '.riff-data', 'state.json'), `${JSON.stringify({ version: 1, phases }, null, 2)}\n`);
  }
  return root;
}

test('the dashboard reads roadmaps in both formats through the shared module and shows the same phases and states as before', () => {
  for (const name of Object.keys(ROADMAPS)) {
    const roadmap = dashboardRoadmap(roadmapProject(name));
    const shown = roadmap.phases.map((phase) => [phase.id, phase.slug, phase.title, phase.status, phase.priority, phase.description, phase.depends_on]);
    assert.deepEqual({ name: roadmap.name, description: roadmap.description, phases: shown }, SHOWN_BEFORE[name], name);
  }
  const empty = realpathSync(mkdtempSync(path.join(tmpdir(), 'riff-dashboard-empty-')));
  scratch.push(empty);
  assert.equal(dashboardRoadmap(empty), null);
});

test('a fixture roadmap shows the same phases in the dashboard and in riff status', () => {
  const columns = { ready: 'todo', active: 'in-progress', completed: 'done', skipped: 'skipped', blocked: 'blocked', parked: 'blocked', awaiting_human: 'blocked' };
  for (const name of ['canonical', 'rootEntries']) {
    const root = fixture();
    writeFileSync(path.join(root, 'ROADMAP.yaml'), `${JSON.stringify(ROADMAPS[name].roadmap, null, 2)}\n`);
    runCli(root, 'init', '--project-root', root, '--non-interactive');
    runCli(root, 'wave', 'sync');
    const status = JSON.parse(runCli(root, 'status', '--json')).phases;
    const dashboard = dashboardRoadmap(root).phases;
    assert.equal(dashboard.length, status.length, name);
    assert.ok(status.length > 0, name);
    for (const phase of status) {
      const shown = dashboard.find((entry) => entry.id === phase.id);
      assert.ok(shown, `${name}: ${phase.id} is missing from the dashboard`);
      assert.equal(shown.status, columns[phase.status], `${name}: ${phase.id}`);
      // A phase written without a title is shown under its humanized slug.
      if (phase.title) assert.equal(shown.title, phase.title, `${name}: ${phase.id}`);
    }
  }
});

// ---------- The real server, started with Bun ----------

const bunInstalled = spawnSync('bun', ['--version'], { stdio: 'ignore' }).status === 0;
const dashboardRoot = path.join(PLUGIN_ROOT, 'dashboard');
const serverSkip = !bunInstalled
  ? 'Bun is not installed on this machine: the dashboard server runs on Bun, so the tests that start it are skipped'
  : !existsSync(path.join(dashboardRoot, 'node_modules'))
    ? 'the dashboard dependencies are not installed: run `bun install` in riff/dashboard to run the server tests'
    : false;
// CI installs Bun and the dashboard dependencies: there a skip means the setup step is gone, so it fails instead.
if (serverSkip && process.env.CI) test('the dashboard server tests run in CI', () => assert.fail(`${serverSkip}; the CI workflow must install Bun and the dashboard dependencies`));

test('the dashboard names the phase riff next would start, not the first phase marked ready', { skip: !bunInstalled && 'Bun is not installed on this machine' }, () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'riff-dashboard-next-')));
  scratch.push(root);
  mkdirSync(path.join(root, '.riff-data'), { recursive: true });
  // `waiting` comes first and is marked ready, but its dependency isn't completed; `urgent` outranks `later`.
  const phases = [
    { id: 'waiting', title: 'Waiting', status: 'ready', priority: 'P0', depends_on: ['later'] },
    { id: 'later', title: 'Later', status: 'ready', priority: 'P2' },
    { id: 'urgent', title: 'Urgent', status: 'ready', priority: 'P0' },
  ];
  writeFileSync(path.join(root, '.riff-data', 'state.json'), `${JSON.stringify({ version: 1, phases })}\n`);
  const script = `import { parseProjectState } from ${JSON.stringify(path.join(dashboardRoot, 'parsers', 'state.ts'))}; console.log(JSON.stringify(parseProjectState(${JSON.stringify(root)})));`;
  const result = spawnSync('bun', ['-e', script], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const state = JSON.parse(result.stdout.trim().split('\n').pop());
  assert.equal(state.next_action, 'Run the next ready phase: urgent - Urgent.');
});

function otherAddress() {
  const candidates = Object.values(networkInterfaces()).flat().filter((entry) => entry && !entry.internal);
  return candidates.find((entry) => entry.family === 'IPv4')?.address
    ?? candidates.find((entry) => entry.family === 'IPv6' && !entry.address.startsWith('fe80'))?.address
    ?? null;
}

async function freePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen({ port: 0, host: '127.0.0.1' }, resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

describe('dashboard server', { skip: serverSkip }, () => {
  let child;
  let port;
  let home;
  let origin;

  function call(method, route, { headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      // A browser sends a Content-Length with a fetch body; Bun ignores a chunked DELETE body.
      const length = body === undefined ? {} : { 'content-length': Buffer.byteLength(body) };
      const req = request({ host: '127.0.0.1', port, method, path: route, headers: { host: `127.0.0.1:${port}`, ...length, ...headers } }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(text); } catch { /* not JSON */ }
          resolve({ status: res.statusCode, json, headers: res.headers });
        });
      });
      req.on('error', reject);
      if (body !== undefined) req.write(body);
      req.end();
    });
  }

  // What the dashboard's own page sends: its origin, a JSON content type and a JSON body.
  const fromPage = (body) => ({ headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  async function registered() {
    const listed = await call('GET', '/api/projects');
    assert.equal(listed.status, 200);
    return listed.json.projects.map((project) => project.root);
  }

  // The refusals every write route must give, whatever its own validation would say.
  async function assertRefusals(method, route, body) {
    const json = JSON.stringify(body);
    const cases = [
      ['another origin', { origin: 'http://attacker.example', 'content-type': 'application/json' }, json, 403],
      ['another local port', { origin: `http://127.0.0.1:${port + 1}`, 'content-type': 'application/json' }, json, 403],
      ['an opaque origin', { origin: 'null', 'content-type': 'application/json' }, json, 403],
      ['no origin', { 'content-type': 'application/json' }, json, 403],
      ['a form body', { origin, 'content-type': 'application/x-www-form-urlencoded' }, 'path=%2Ftmp', 415],
      ['a text body', { origin, 'content-type': 'text/plain' }, json, 415],
      ['malformed JSON', { origin, 'content-type': 'application/json' }, '{"path":', 400],
      ['a JSON value that is not an object', { origin, 'content-type': 'application/json' }, '"text"', 400],
    ];
    for (const [label, headers, payload, expected] of cases) {
      const response = await call(method, route, { headers, body: payload });
      assert.equal(response.status, expected, `${method} ${route} with ${label}`);
      assert.match(response.json?.error ?? '', /refused/i, `${method} ${route} with ${label}`);
    }
  }

  before(async () => {
    home = realpathSync(mkdtempSync(path.join(tmpdir(), 'riff-dashboard-home-')));
    scratch.push(home);
    port = await freePort();
    origin = `http://127.0.0.1:${port}`;
    // HOST is set to every interface on purpose: the server must ignore it and stay on loopback.
    child = spawn('bun', ['run', 'server.ts'], {
      cwd: dashboardRoot,
      env: { ...process.env, HOME: home, PORT: String(port), HOST: '0.0.0.0', HOSTNAME: '0.0.0.0', RIFF_DASHBOARD_INSTANCE: 'test' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try { if ((await call('GET', '/api/instance')).status === 200) return; } catch { /* not listening yet */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`the dashboard server did not start:\n${output}`);
  });

  after(() => { child?.kill('SIGTERM'); });

  test('the server binds to the loopback address only and refuses a connection through another address', async (t) => {
    await new Promise((resolve, reject) => {
      const socket = connect({ host: '127.0.0.1', port }, () => { socket.destroy(); resolve(); });
      socket.on('error', reject);
    });
    const address = otherAddress();
    if (!address) {
      t.diagnostic('this machine has no address other than loopback: the refusal through another address is not checked');
      return;
    }
    const outcome = await new Promise((resolve) => {
      const socket = connect({ host: address, port, timeout: 2000 }, () => { socket.destroy(); resolve('connected'); });
      socket.on('timeout', () => { socket.destroy(); resolve('timeout'); });
      socket.on('error', (error) => resolve(error.code));
    });
    assert.notEqual(outcome, 'connected', `a connection through ${address} was accepted`);
  });

  test('a name other than the loopback names is refused, even when it resolves to the machine', async () => {
    const foreign = await call('GET', '/api/projects', { headers: { host: `attacker.example:${port}` } });
    assert.equal(foreign.status, 403);
    const rebound = await call('POST', '/api/projects', {
      headers: { host: `attacker.example:${port}`, origin: `http://attacker.example:${port}`, 'content-type': 'application/json' },
      body: JSON.stringify({ path: home }),
    });
    assert.equal(rebound.status, 403);
    assert.equal((await call('GET', '/api/projects', { headers: { host: `localhost:${port}` } })).status, 200);
    assert.deepEqual(await registered(), []);
  });

  test('add a project: refuses another origin or a body that is not JSON, and the page can still add one', async () => {
    const project = roadmapProject('plainList');
    await assertRefusals('POST', '/api/projects', { path: project });
    assert.deepEqual(await registered(), []);
    const added = await call('POST', '/api/projects', fromPage({ path: project }));
    assert.equal(added.status, 200, JSON.stringify(added.json));
    assert.deepEqual(await registered(), [project]);
    assert.ok(existsSync(path.join(home, '.config', 'riff-dashboard', 'registry.json')));
    await call('DELETE', `/api/projects/${path.basename(project).toLowerCase()}`, fromPage({}));
  });

  test('remove a project: refuses another origin or a body that is not JSON, and the page can still remove one', async () => {
    const project = roadmapProject('rootEntries');
    assert.equal((await call('POST', '/api/projects', fromPage({ path: project }))).status, 200);
    const route = `/api/projects/${encodeURIComponent(path.basename(project).toLowerCase())}`;
    await assertRefusals('DELETE', route, {});
    assert.ok((await registered()).includes(project));
    const removed = await call('DELETE', route, fromPage({}));
    assert.equal(removed.status, 200, JSON.stringify(removed.json));
    assert.ok(!(await registered()).includes(project));
  });

  test('pick a folder: refuses another origin or a body that is not JSON', async () => {
    // A request that passes would open the folder dialog of the machine, so only the refusals are sent.
    await assertRefusals('POST', '/api/pick-folder', {});
  });

  test('review an observation: refuses another origin or a body that is not JSON, and passes the page request on', async () => {
    const route = '/api/projects/unknown-project/observations/finding';
    const body = { status: 'resolved', revision: 'revision', note: 'Checked by hand' };
    await assertRefusals('POST', route, body);
    assert.equal((await call('POST', route, fromPage(body))).status, 404);
  });

  test('the raw view of a phase gets each phase file with its content, and the plan preview runs sandboxed', async () => {
    const project = roadmapProject('canonical');
    const folder = path.join(project, '.riff-data', 'dashboard', 'phases', '1-catalog-page');
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'PLAN.md'), '# Plan\n\nShip the catalog.\n');
    writeFileSync(path.join(folder, 'SUMMARY.md'), '# Summary\n\nShipped.\n');
    mkdirSync(path.join(project, '.planning', 'preview'), { recursive: true });
    writeFileSync(path.join(project, '.planning', 'preview', 'plan-preview.html'), '<!doctype html><script>fetch("/api/projects")</script>');
    assert.equal((await call('POST', '/api/projects', fromPage({ path: project }))).status, 200);
    const slug = encodeURIComponent(path.basename(project).toLowerCase());
    const detail = await call('GET', `/api/projects/${slug}/phase/1`);
    assert.equal(detail.status, 200, JSON.stringify(detail.json));
    const files = Object.fromEntries(detail.json.raw_files.map((file) => [file.path, file.content]));
    assert.equal(files['.riff-data/dashboard/phases/1-catalog-page/PLAN.md'], '# Plan\n\nShip the catalog.\n');
    assert.equal(files['.riff-data/dashboard/phases/1-catalog-page/SUMMARY.md'], '# Summary\n\nShipped.\n');
    assert.ok(detail.json.raw_paths.plan.endsWith('PLAN.md'));
    const preview = await call('GET', `/api/projects/${slug}/preview`);
    assert.equal(preview.status, 200);
    assert.match(preview.headers['content-security-policy'], /(^|;\s*)sandbox allow-scripts(;|$)/);
    assert.match(preview.headers['content-security-policy'], /connect-src 'none'/);
    assert.doesNotMatch(preview.headers['content-security-policy'], /allow-same-origin/);
    await call('DELETE', `/api/projects/${slug}`, fromPage({}));
  });

  test('decide an improvement: refuses another origin or a body that is not JSON, and passes the page request on', async () => {
    const route = '/api/projects/unknown-project/improvements/improvement';
    const body = { status: 'dismissed', note: 'Dismissed from the dashboard' };
    await assertRefusals('POST', route, body);
    assert.equal((await call('POST', route, fromPage(body))).status, 404);
  });
});
