// A driver for the twelve-phase fixture: it executes only the actions the pilot returns, with the stand-in
// reviewers of test/helpers/reviewers.mjs, and records each action. Later tests (set-aside phases, the turn-end
// hook, kill points, background reviews) reuse `setupProject`, `execute` and `drive`.
import { execFile } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nextAction } from '../../../riff/lib/pilot/index.mjs';
import { baseEnv, cleanup, cli, FAKE, git, plan, record, roots } from '../../helpers/reviewers.mjs';

const PROJECT = fileURLToPath(new URL('./project/', import.meta.url));

// A fresh project from the fixture files: Git repository with one baseline commit, stand-in reviewer CLIs,
// RIFF initialized and the roadmap synchronized. The temporary folder is removed by the helpers' cleanup().
export function setupProject() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'riff-twelve-phases-')));
  roots.push(root);
  git(root, 'init', '-q');
  for (const file of readdirSync(PROJECT)) copyFileSync(path.join(PROJECT, file), path.join(root, file));
  writeFileSync(path.join(root, '.gitignore'), '.fixture-home/\n');
  mkdirSync(path.join(root, '.fixture-home'), { recursive: true });
  for (const via of ['codex', 'claude', 'opencode', 'agy']) {
    writeFileSync(path.join(root, `.fixture-home/fake-${via}`), FAKE);
    chmodSync(path.join(root, `.fixture-home/fake-${via}`), 0o755);
  }
  plan(root, {});
  git(root, 'add', '--', '.gitignore', ...readdirSync(PROJECT));
  commit(root, 'Baseline');
  riff(root, 'init', '--project-root', root, '--non-interactive');
  riff(root, 'wave', 'sync');
  return root;
}

function commit(root, message) {
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message);
}

// Runs one RIFF command in the project; exit 75 (the review printed its verdict, the lock was busy) is a success.
export function riff(root, ...args) {
  const result = cli(root, {}, ...args);
  if (result.status !== 0 && result.status !== 75) throw new Error(`riff ${args.join(' ')} exited ${result.status}:\n${result.text}`);
  return result.stdout;
}

// What the agent does for an action without a command, as the fixture defines it: building a phase writes its
// one owned file and stages it; a commit commits the staged candidate.
const AGENT_STEPS = {
  build: (root, action) => {
    mkdirSync(path.join(root, 'src'), { recursive: true });
    writeFileSync(path.join(root, 'src', `${action.phase}.txt`), `${action.phase}\n`);
    git(root, 'add', '--', `src/${action.phase}.txt`);
  },
  commit: (root, action) => commit(root, `Deliver ${action.phase}`),
};

// Executes one action. A review prints the record command of each artifact; the driver runs them as printed.
export function execute(root, action) {
  if (action.command === null) {
    const step = AGENT_STEPS[action.action];
    if (!step) throw new Error(`the fixture driver has no step for ${action.action}: ${action.reason}`);
    step(root, action);
    return;
  }
  if (action.action === 'improve') {
    const file = action.command[action.command.indexOf('--file') + 1];
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), '[]\n');
  }
  const output = riff(root, ...action.command);
  if (['review', 'delivery-review'].includes(action.action)) {
    const result = JSON.parse(output);
    for (const command of [result.record ?? []].flat()) {
      const recorded = record(root, command);
      if (recorded.status !== 0) throw new Error(`record command failed: ${command}\n${recorded.text}`);
    }
  }
}

// Asks the pilot for the next action and executes it until `final-report` or `stop`. Returns every action seen,
// the last one included. The pilot runs in process, with the environment the CLI commands get.
export function drive(root, { limit = 400 } = {}) {
  const actions = [];
  const saved = { ...process.env };
  Object.assign(process.env, baseEnv(root));
  try {
    while (actions.length < limit) {
      const action = nextAction(root);
      // The same action right after it was executed means the command changed nothing the pilot reads: a loop.
      if (JSON.stringify(action) === JSON.stringify(actions.at(-1))) throw Object.assign(new Error(`the pilot repeated ${JSON.stringify(action)}`), { actions });
      actions.push(action);
      if (['final-report', 'stop'].includes(action.action)) return actions;
      execute(root, action);
    }
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
  throw Object.assign(new Error(`no final report after ${limit} actions; last: ${JSON.stringify(actions.at(-1))}`), { actions });
}

// A whole run in a child process, so that several runs proceed side by side: a fresh project driven to the final
// report, then the final report's command and the pilot's answer after it. Resolves with
// `{ actions, after }`; the child removes its project.
export function driveInChild() {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [fileURLToPath(import.meta.url), '--whole-run'], { maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${error.message}\n${stderr}`));
      else resolve(JSON.parse(stdout));
    });
  });
}

function wholeRun() {
  const root = setupProject();
  try {
    const actions = drive(root);
    const last = actions.at(-1);
    if (last.action === 'final-report') riff(root, ...last.command);
    Object.assign(process.env, baseEnv(root));
    process.stdout.write(JSON.stringify({ actions, after: nextAction(root) }));
  } finally { cleanup(); }
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--whole-run') wholeRun();
