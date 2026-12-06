// The whole run, end to end (P-026): the twelve-phase fixture driven with `riff next --json` only, once per host
// integration, with stand-in hosts and reviewers. One scenario holds every event a real run meets:
//
// - an access of the run contract missing at preflight, then provided by the owner before launch;
// - two phases built side by side (p03 and p04, one batch);
// - a review that fails twice (p12, the last open phase, so reviewed blocking): its best attempt is kept;
// - a `verify_later` item (p10): the run goes on, the third party answers before the final report;
// - a background review that fails (p08): a correction phase (p13) is appended and built;
// - a kill in the middle: the session dies while the validation of p05 runs, and a new session takes the run over.
//
// The run must reach its final report with no stop and no set-aside, and `riff metrics` on its log must report
// zero questions. The agent's own steps (writing a note, staging, committing) are done here; every RIFF command
// the agent runs is the one `riff next` names. The owner and the third party act only where the list above says.
//
// Each host runs in its own child process, so the hosts proceed side by side.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { listModules } from '../../riff/lib/core/cli.mjs';
import { commandWords } from '../../riff/lib/pilot/facts.mjs';
import { listJobs } from '../../riff/lib/run.mjs';
import { cleanup, CLI, PLUGIN_ROOT } from '../helpers/cli.mjs';
import { hostIntegrations, prepareHostProject } from '../helpers/hosts.mjs';
import { FAKE, git } from '../helpers/reviewers.mjs';

const SELF = fileURLToPath(import.meta.url);
const HOST = process.argv.includes('--host') ? process.argv[process.argv.indexOf('--host') + 1] : null;
const FIXTURE = fileURLToPath(new URL('../fixtures/twelve-phases/project/', import.meta.url));
const CATALOG = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, 'references', 'model-profiles.json'), 'utf8'));

// The reviewer CLIs RIFF can bridge: each runner module that names a binary. Each gets the stand-in below.
const RUNNERS = path.join(PLUGIN_ROOT, 'lib', 'review', 'runners');
const BRIDGES = (await Promise.all(listModules(RUNNERS).map(async (name) => ({ name, module: await import(path.join(RUNNERS, `${name}.mjs`)) }))))
  .filter((entry) => typeof entry.module.binary === 'function').map((entry) => entry.name);

const ACCESS = 'FIXTURE_NOTES_TOKEN';
const SECRET = 'planted-token-value-7f3a';
const finding = (severity, title) => ({ severity, title, location: 'src/file.txt:1', evidence: 'Seen in the diff.', recommendation: 'Fix it.' });
// Successive verdicts of a review of `<type>:<phase>`; the last entry repeats.
const FAILING = {
  'functional:p12': [[finding('HIGH', 'The p12 note lacks its date')], [finding('HIGH', 'The p12 note lacks its date'), finding('HIGH', 'The p12 note lacks its author')]],
  'functional:p08': [[finding('HIGH', 'The p08 note lacks its date')]],
};

// The stand-in reviewers of the helpers, with one addition: fake-failing.json gives the findings of each successive
// review of a phase and type.
const STANDIN = FAKE.replace("const body = behavior === 'invalid'", `const failing = (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'fake-failing.json'), 'utf8')); } catch { return {}; } })();
const reviewed = (prompt.match(/^Phase (\\S+):/m) || [])[1];
const reviewType = (prompt.match(/Review type: (\\w+)/) || [])[1];
const failRounds = reviewed ? failing[reviewType + ':' + reviewed] : null;
if (failRounds) {
  const counter = path.join(dir, 'fake-round-' + reviewType + '-' + reviewed);
  const seen = fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0;
  fs.writeFileSync(counter, String(seen + 1));
  verdicts.pass = { status: 'fail', summary: 'Fake reviewer found blocking findings.', evidence: ['Read the staged diff.'], findings: failRounds[Math.min(seen, failRounds.length - 1)] };
}
const body = behavior === 'invalid'`);
assert.notEqual(STANDIN, FAKE, 'the stand-in reviewer of the helpers changed: update the failing extension');

// ---------- A stand-in host session ----------

// A long-lived process that runs RIFF commands for one session (RIFF_SESSION), so the commands see it as the agent's
// process. Killing it kills its process group, as a host crash would; a detached job lives in its own group.
const SESSION_HOST = `
const { spawnSync } = require('node:child_process');
let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  for (let index = buffer.indexOf('\\n'); index >= 0; index = buffer.indexOf('\\n')) {
    const { args, env } = JSON.parse(buffer.slice(0, index));
    buffer = buffer.slice(index + 1);
    const result = spawnSync(process.execPath, args, { encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 });
    process.stdout.write(JSON.stringify({ status: result.status, stdout: result.stdout, stderr: result.stderr }) + '\\n');
  }
});
`;

const sessions = [];

// `world` holds what the owner provided since the session started; every command gets it.
function session(root, id, env, world) {
  const child = spawn(process.execPath, ['-e', SESSION_HOST], { cwd: root, env: { ...env, RIFF_SESSION: id }, detached: true, stdio: ['pipe', 'pipe', 'inherit'] });
  sessions.push(child);
  const waiting = [];
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (let index = buffer.indexOf('\n'); index >= 0; index = buffer.indexOf('\n')) {
      waiting.shift()(JSON.parse(buffer.slice(0, index)));
      buffer = buffer.slice(index + 1);
    }
  });
  const send = (args, extra) => child.stdin.write(`${JSON.stringify({ args: [CLI, ...args], env: { ...world, ...extra } })}\n`);
  const run = (args, extra = {}) => new Promise((resolve) => { waiting.push(resolve); send(args, extra); });
  const ok = async (args, extra) => {
    const result = await run(args, extra);
    // 75: a review printed its verdict but the lock was busy; its record command follows.
    if (result.status !== 0 && result.status !== 75) throw new Error(`riff ${args.join(' ')} exited ${result.status} in ${id}:\n${result.stderr}${result.stdout}`);
    return result.stdout;
  };
  return {
    id, run, ok,
    next: async () => JSON.parse(await ok(['next', '--json'])),
    // Starts a command without waiting for its answer, so the session can be killed in the middle.
    start: (args, extra = {}) => send(args, extra),
    kill: () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } },
  };
}

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const jobDirs = (root) => {
  const folder = path.join(root, '.riff-data', 'jobs');
  return existsSync(folder) ? readdirSync(folder).sort().map((name) => path.join(folder, name)) : [];
};

async function until(check, what) {
  for (let tries = 0; tries < 1200; tries += 1) {
    const value = check();
    if (value) return value;
    await pause(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

// ---------- The scenario on one host ----------

function prepare(host, module) {
  const project = prepareHostProject(host, { env: module.SESSION_ENV });
  const { root, home } = project;
  const reviewers = path.join(home, 'reviewers');
  mkdirSync(reviewers, { recursive: true });
  const env = { ...project.env };
  for (const via of BRIDGES) {
    writeFileSync(path.join(reviewers, `fake-${via}`), STANDIN, { mode: 0o755 });
    env[`RIFF_REVIEW_${via.toUpperCase()}_BIN`] = path.join(reviewers, `fake-${via}`);
  }
  writeFileSync(path.join(reviewers, 'fake-plan.json'), '{}');
  writeFileSync(path.join(reviewers, 'fake-failing.json'), JSON.stringify(FAILING));
  for (const file of readdirSync(FIXTURE)) copyFileSync(path.join(FIXTURE, file), path.join(root, file));
  // p10 declares a check that only a third party can make.
  const roadmap = readFileSync(path.join(root, 'ROADMAP.yaml'), 'utf8');
  const p10 = '    verify:\n      - test -f src/p10.txt\n';
  assert.ok(roadmap.includes(p10));
  writeFileSync(path.join(root, 'ROADMAP.yaml'), roadmap.replace(p10, `${p10}    verify_later:\n      - check: The provider confirms the format of the p10 note\n        needs: third-party\n`));
  mkdirSync(path.join(root, 'docs', 'specs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'specs', 'run-contract.json'), `${JSON.stringify({
    version: 1,
    review_mode: 'background',
    accesses: [{ id: 'A-001', phases: ['*'], kind: 'env', name: ACCESS, purpose: 'Reads the notes service' }],
  }, null, 2)}\n`);
  writeFileSync(path.join(root, '.gitignore'), '.home/\n');
  git(root, 'add', '--', '.gitignore', 'docs/specs/run-contract.json', ...readdirSync(FIXTURE));
  commit(root, 'Baseline');
  project.install();
  return { root, home, env };
}

function commit(root, message) {
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message);
}

const stage = (root, file, text) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
  git(root, 'add', '--', file);
};

// What the agent does for an action whose command is null, as the reason says.
async function agentStep(root, current, action) {
  const generated = YAML.parse(readFileSync(path.join(root, 'ROADMAP.yaml'), 'utf8')).phases.find((phase) => phase.id === action.phase && phase.generated === true);
  if (action.action === 'build' && generated) return stage(root, generated.owns[0], `${generated.corrects} corrected\n`);
  if (action.action === 'build') return stage(root, `src/${action.phase}.txt`, `${action.phase}\n`);
  if (action.action === 'fix') return stage(root, `src/${action.phase}.txt`, `${action.phase} corrected ${Date.now()}\n`);
  if (action.action === 'commit') return commit(root, `Deliver ${action.phase}`);
  if (action.action === 'validate') {
    // A correction phase keeps the checks of the phase it corrects: they could not fail before its work.
    const paths = action.reason.match(/--paths (\[[^\]]*\])/)[1];
    return current.ok(['wave', 'validate', action.phase, '--run', '--paths', paths, '--already-green', 'The correction keeps the checks of the phase it corrects']);
  }
  throw new Error(`no agent step for ${action.action}: ${action.reason}`);
}

async function execute(root, current, action) {
  if (action.command === null) return agentStep(root, current, action);
  if (action.action === 'improve') writeFileSync(path.join(root, action.command[action.command.indexOf('--file') + 1]), '[]\n');
  const output = await current.ok(action.command);
  if (['review', 'delivery-review'].includes(action.action)) {
    for (const command of [JSON.parse(output).record ?? []].flat()) await current.ok(commandWords(command).slice(1));
  }
  return output;
}

async function scenario(host) {
  const module = await import(hostIntegrations().find((entry) => entry.name === host).files.agents);
  const { root, home, env } = prepare(host, module);
  const world = {};
  const notes = {};
  let count = 0;
  let current = session(root, `session-${count}`, env, world);
  const actions = [];
  try {
    for (;;) {
      const action = await current.next();
      if (JSON.stringify(action) === JSON.stringify(actions.at(-1))) throw new Error(`the pilot repeated ${JSON.stringify(action)}`);
      actions.push(action);
      if (actions.length > 400) throw new Error('no final report after 400 actions');
      if (action.action === 'stop' || action.action === 'set-aside') break;

      // Before launch the access is missing; the owner provides it and checks it, as the stop would ask.
      if (action.action === 'preflight' && !notes.preflight) {
        const missing = await current.run(action.command);
        world[ACCESS] = SECRET;
        const provided = await current.run(['preflight']);
        notes.preflight = { missing: { status: missing.status, stdout: missing.stdout }, provided: { status: provided.status, stdout: provided.stdout } };
        continue;
      }

      // The kill: the session dies while the validation of p05 runs; its job goes on, detached.
      if (action.action === 'validate' && action.phase === 'p05' && action.command && !notes.kill) {
        const before = jobDirs(root);
        current.start(action.command);
        const job = await until(() => jobDirs(root).find((dir) => !before.includes(dir) && existsSync(path.join(dir, 'pid'))), 'the validation job');
        current.kill();
        await until(() => existsSync(path.join(job, 'exit.json')), 'the end of the validation job');
        current = session(root, `session-${++count}`, env, world);
        const told = await current.next();
        notes.kill = { told, jobs: jobDirs(root).length - before.length };
        actions.push(told);
        await execute(root, current, told);
        continue;
      }

      if (action.action === 'final-report') {
        // The third party answers the deferred check of p10; the evidence is its answer.
        const queue = await current.ok(['deferred', 'list']);
        const answer = path.join(home, 'provider-answer.txt');
        writeFileSync(answer, 'The provider confirms the format of the p10 note.\n');
        const id = queue.match(/V-\d{4}/)[0];
        notes.deferred = { queue, resolved: await current.ok(['deferred', 'resolve', id, '--evidence', answer, '--status', 'pass']) };
        notes.finished = await execute(root, current, action);
        break;
      }
      await execute(root, current, action);
    }
    const report = notes.finished ? readFileSync(path.join(root, notes.finished.match(/^Final report: (.+)$/m)[1]), 'utf8') : null;
    const metrics = JSON.parse(await current.ok(['metrics', '--json']));
    const metricsText = await current.ok(['metrics']);
    const state = JSON.parse(readFileSync(path.join(root, '.riff-data', 'state.json'), 'utf8'));
    const events = readFileSync(path.join(root, '.riff-data', 'events.ndjson'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
    const after = await current.next();
    return {
      host, actions, notes, report, metrics, metricsText, after,
      phases: state.phases.map((phase) => ({ id: phase.id, status: phase.status, acceptance: phase.acceptance?.source ?? null, correction: phase.correction?.id ?? null })),
      generated: YAML.parse(readFileSync(path.join(root, 'ROADMAP.yaml'), 'utf8')).phases.filter((phase) => phase.generated === true).map(({ id, corrects, depends_on: dependsOn }) => ({ id, corrects, dependsOn })),
      deferred: state.deferred,
      events: events.map(({ type, phase, missing }) => ({ type, phase, missing })),
      leaked: [readFileSync(path.join(root, '.riff-data', 'events.ndjson'), 'utf8'), readFileSync(path.join(root, '.riff-data', 'state.json'), 'utf8'), report ?? ''].some((text) => text.includes(SECRET)),
      batchCommit: git(root, 'log', '--format=%H', '--grep', '^Deliver p03$').split('\n').map((hash) => git(root, 'show', '--name-only', '--format=', hash).split('\n').sort()),
      profile: CATALOG.roles.hosts[host]?.['whole-phase'] ?? null,
    };
  } finally {
    for (const child of sessions) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }
    // Nothing detached outlives the scenario.
    const deadline = Date.now() + 60_000;
    while (listJobs(root).some((job) => job.status === 'running') && Date.now() < deadline) await pause(50);
  }
}

if (HOST) {
  try { process.stdout.write(JSON.stringify(await scenario(HOST))); }
  finally { cleanup(); }
} else {
  // Every host's scenario starts at once, in its own child process with no RIFF variable of the caller.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^RIFF_/.test(key)));
  const runs = new Map(hostIntegrations().map(({ name }) => [name, new Promise((resolve, reject) => {
    execFile(process.execPath, [SELF, '--host', name], { env, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`[host ${name}] ${error.message}\n${stderr}`));
      else resolve(JSON.parse(stdout));
    });
  })]));

  test('the scenario runs on every host integration', () => {
    assert.ok(runs.size >= 2, `only ${[...runs.keys()].join(', ')}`);
  });

  for (const [name, pending] of runs) {
    test(`a whole twelve-phase run on ${name}: driven by riff next only, no stop, zero questions`, async () => {
      const run = await pending;
      const { actions, notes } = run;
      const index = (match) => actions.findIndex(match);
      const is = (kind, phase) => (action) => action.action === kind && (phase === undefined || action.phase === phase);

      // The host fixture really drove the run: each build carries this host's worker profile.
      assert.ok(run.profile, `the catalog names no whole-phase profile for ${name}`);
      assert.ok(actions.filter(is('build')).every((action) => action.profile === run.profile), JSON.stringify(actions.filter(is('build'))));

      // An access missing at preflight, then provided before the first activation.
      assert.ok(index(is('preflight')) >= 0 && index(is('preflight')) < index(is('activate')));
      assert.equal(notes.preflight.missing.status, 1);
      assert.match(notes.preflight.missing.stdout, new RegExp(`A-001.*${ACCESS}`));
      assert.match(notes.preflight.missing.stdout, /1 of 1 access\(es\) missing/);
      assert.equal(notes.preflight.provided.status, 0);
      assert.match(notes.preflight.provided.stdout, /All 1 access\(es\) ok\./);
      assert.deepEqual(run.events.filter((entry) => entry.type === 'preflight_checked').map((entry) => entry.missing), [['A-001'], []]);
      assert.equal(run.events.filter((entry) => entry.type === 'activation_refused').length, 0);
      assert.equal(run.leaked, false, 'the access value never reaches the state, the log or the report');

      // Two phases built side by side: both active, both built before either is validated, one commit for both.
      const batch = actions.slice(index(is('activate', 'p03')), index(is('commit', 'p03')) + 1);
      assert.deepEqual(batch.filter(is('activate')).map((action) => action.phase), ['p03', 'p04']);
      assert.deepEqual(batch.filter(is('build')).map((action) => action.phase).sort(), ['p03', 'p04']);
      assert.ok(batch.findLastIndex(is('build')) < batch.findIndex(is('validate')), JSON.stringify(batch.map((action) => [action.action, action.phase])));
      assert.deepEqual(run.batchCommit, [['src/p03.txt', 'src/p04.txt']]);

      // A review that fails twice: one fix between the two failed rounds, then the best attempt, kept with its
      // question in the final report.
      const p12 = actions.slice(index(is('activate', 'p12')), index(is('complete', 'p12')) + 1);
      assert.deepEqual(p12.filter((action) => ['review', 'fix', 'accept-best-attempt'].includes(action.action)).map((action) => action.action), ['review', 'fix', 'review', 'accept-best-attempt']);
      assert.deepEqual(p12.find(is('accept-best-attempt')).command, ['wave', 'complete', 'p12', '--best-attempt']);
      assert.equal(run.phases.find((phase) => phase.id === 'p12').acceptance, 'best-attempt');
      assert.match(run.report, /^- p12 Add p12: accepted as best attempt at [0-9a-f]{12}, 1 open finding\(s\) kept as residual risks\. Question: /m);

      // A verify_later item: opened when p10 completed, the run went on, resolved by the third party's answer.
      const opened = run.events.findIndex((entry) => entry.type === 'deferred_opened' && entry.phase === 'p10');
      assert.ok(opened >= 0);
      assert.ok(index(is('activate', 'p11')) > index(is('complete', 'p10')), 'the next phase starts while the check is open');
      assert.match(actions.at(-1).reason, /1 deferred check\(s\) are still open/);
      assert.match(notes.deferred.queue, /^V-0001 open +p10 +needs third-party/);
      assert.match(notes.deferred.resolved, /^V-0001 passed/);
      assert.deepEqual(run.deferred.map((entry) => [entry.id, entry.phase, entry.needs, entry.status]), [['V-0001', 'p10', 'third-party', 'pass']]);
      assert.match(run.report, /## Deferred queue\n- V-0001 /);

      // A background review that fails: its verdict is recorded later and appends the correction phase p13.
      assert.ok(actions.some((action) => action.action === 'review-detached' && action.command.includes('p08')));
      assert.ok(index(is('complete', 'p08')) < index((action) => action.action === 'record' && action.command.slice(0, 4).join(' ') === 'wave complete p08 --review'));
      assert.deepEqual(run.generated, [{ id: 'p13', corrects: 'p08', dependsOn: ['p08'] }]);
      assert.equal(run.phases.find((phase) => phase.id === 'p08').correction, 'p13');
      assert.ok(actions.some(is('build', 'p13')) && actions.some(is('complete', 'p13')));
      assert.match(run.report, /^- p08 Add p08: completed at [0-9a-f]{12}; its functional review failed in the background, corrected by p13$/m);

      // A kill in the middle: the validation job outlived its session, and the new session took the run over.
      assert.equal(notes.kill.jobs, 1, 'the validation ran once');
      assert.deepEqual([notes.kill.told.action, notes.kill.told.command], ['resume', ['wave', 'resume', 'p05']], notes.kill.told.reason);
      assert.match(notes.kill.told.reason, /session-0/);
      assert.equal(run.events.filter((entry) => entry.type === 'validation' && entry.phase === 'p05').length, 1);
      assert.ok(index(is('validate', 'p05')) < index(is('resume', 'p05')) && index(is('resume', 'p05')) < index(is('commit', 'p05')));

      // The end: the final report, with no stop that needs a human, and zero questions in riff metrics.
      assert.equal(actions.at(-1).action, 'final-report', JSON.stringify(actions.at(-1)));
      assert.equal(actions.filter((action) => ['stop', 'set-aside'].includes(action.action)).length, 0);
      assert.equal(run.events.filter((entry) => ['phase_parked', 'phase_blocked', 'phase_awaiting_human'].includes(entry.type)).length, 0);
      assert.match(notes.finished, /Final report: .*R-0001\.md/);
      assert.equal(run.phases.length, 13);
      assert.ok(run.phases.every((phase) => phase.status === 'completed'), JSON.stringify(run.phases));
      assert.match(run.report, /^- Stops that needed a human: 0$/m);
      assert.equal(run.report.split('\n').filter((line) => /^- p\d\d /.test(line)).length, 13);
      assert.equal(run.metrics.total.questions, 0);
      assert.equal(run.metrics.projects[0].runs.find((entry) => entry.id === 'R-0001').final_report, true);
      assert.match(run.metricsText, /Stops that needed a human: 0/);
      assert.match(run.after.reason, /No run is open and the roadmap is complete/);
    });
  }

}
