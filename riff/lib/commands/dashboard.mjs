import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { executable, fail, now, parseOptions, sha } from '../core/cli.mjs';
import { gitRoot } from '../core/git.mjs';
import { PLUGIN_ROOT, readJson, writeJson } from '../core/paths.mjs';
import { activeLabel } from '../core/state.mjs';
import { dashboardData, portAvailable } from '../dashboard.mjs';
import { registerDashboardProject } from '../install/registry.mjs';

export const usage = [
  "riff dashboard [--port 4000|--no-open|--snapshot|--check]",
];

async function dashboardIdentity(url) {
  let response;
  try {
    response = await fetch(`${url}/api/instance`, { signal: AbortSignal.timeout(1_000) });
  } catch {
    return { reachable: false, frameworkRoot: null, instance: null };
  }
  if (!response.ok) return { reachable: true, frameworkRoot: null, instance: null };
  try {
    const data = await response.json();
    return {
      reachable: true,
      frameworkRoot: typeof data.framework_root === 'string' ? path.resolve(data.framework_root) : null,
      instance: typeof data.dashboard_instance === 'string' ? data.dashboard_instance : null,
      pid: Number.isInteger(data.pid) ? data.pid : null,
    };
  } catch {
    return { reachable: true, frameworkRoot: null, instance: null };
  }
}

function dashboardFingerprint(dashboardRoot) {
  const files = [];
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'bun.lock') continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(absolute);
      else if (entry.isFile()) files.push(absolute);
    }
  };
  visit(dashboardRoot);
  visit(path.join(PLUGIN_ROOT, 'lib'));
  files.sort();
  return sha(files.map((file) => `${path.relative(dashboardRoot, file)}:${sha(readFileSync(file))}`).join('\n'));
}

async function dashboardTarget(startPort, explicitPort, dashboardInstance) {
  for (let offset = 0; offset < 20; offset += 1) {
    const port = startPort + offset;
    const url = `http://127.0.0.1:${port}`;
    const identity = await dashboardIdentity(url);
    if (!identity.reachable && await portAvailable(port)) return { port, url, reuse: false };
    if (identity.frameworkRoot === PLUGIN_ROOT && identity.instance === dashboardInstance) return { port, url, reuse: true };
    if (explicitPort) throw new Error(`dashboard port ${port} is already served by another process`);
  }
  throw new Error(`no available dashboard port from ${startPort} to ${startPort + 19}`);
}

async function waitForDashboard(url, dashboardInstance) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const identity = await dashboardIdentity(url);
    if (identity.frameworkRoot === PLUGIN_ROOT && identity.instance === dashboardInstance) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

async function cmdDashboard(tokens) {
  const options = parseOptions(tokens);
  const root = gitRoot();
  if (options.snapshot || options.check) {
    try {
      const data = dashboardData(root);
      if (options.check) process.stdout.write('Dashboard state is readable.\n');
      else process.stdout.write(`${data.project.name ?? 'Unshaped project'}\nProgress: ${data.progress.completed}/${data.progress.total}\nActive: ${activeLabel(data.activeWave)}\nNext ready: ${data.nextReady?.id ?? 'none'}\nHuman action: ${data.humanAction?.reason ?? 'none'}\n`);
    } catch (error) { fail(error.message); }
    return;
  }
  registerDashboardProject(root);
  if (!executable('bun')) fail('Bun is required to run the shared dashboard');

  const dashboardRoot = path.join(PLUGIN_ROOT, 'dashboard');
  if (!existsSync(path.join(dashboardRoot, 'node_modules'))) {
    process.stdout.write('Installing dashboard dependencies once...\n');
    const installed = spawnSync('bun', ['install', '--production'], { cwd: dashboardRoot, stdio: 'inherit' });
    if (installed.status !== 0) fail('dashboard dependency installation failed');
  }

  const processFile = path.join(homedir(), '.config', 'riff-dashboard', 'server.json');
  const prior = readJson(processFile, false);
  const dashboardInstance = dashboardFingerprint(dashboardRoot);
  const requestedPort = Number(options.port ?? prior?.port ?? 4000);
  if (!Number.isInteger(requestedPort) || requestedPort < 1 || requestedPort > 65_535) fail('--port must be a valid TCP port');
  const priorUrl = typeof prior?.url === 'string' ? prior.url : `http://127.0.0.1:${requestedPort}`;
  const priorIdentity = await dashboardIdentity(priorUrl);
  if (
    priorIdentity.reachable &&
    priorIdentity.frameworkRoot === PLUGIN_ROOT &&
    priorIdentity.instance === prior?.dashboardInstance &&
    priorIdentity.pid === prior?.pid &&
    prior?.dashboardInstance !== dashboardInstance &&
    Number.isInteger(prior?.pid)
  ) {
    try { process.kill(prior.pid, 'SIGTERM'); } catch { /* stale process record */ }
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (!(await dashboardIdentity(priorUrl)).reachable) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  let target;
  try { target = await dashboardTarget(requestedPort, options.port !== undefined, dashboardInstance); }
  catch (error) { fail(error.message); }
  const { port, url, reuse } = target;
  if (!reuse) {
    const logFile = path.join(path.dirname(processFile), 'server.log');
    const log = openSync(logFile, 'a', 0o600);
    const child = spawn('bun', ['run', 'server.ts'], {
      cwd: dashboardRoot,
      detached: true,
      stdio: ['ignore', log, log],
      env: { ...process.env, PORT: String(port), RIFF_DASHBOARD_INSTANCE: dashboardInstance },
    });
    closeSync(log);
    child.unref();
    if (!(await waitForDashboard(url, dashboardInstance))) fail(`dashboard failed to start at ${url}; inspect ${logFile}`);
    writeJson(processFile, { version: 1, pid: child.pid, port, url, dashboardRoot, frameworkRoot: PLUGIN_ROOT, dashboardInstance, startedAt: now() });
  } else if (prior?.url !== url || prior?.frameworkRoot !== PLUGIN_ROOT || prior?.dashboardInstance !== dashboardInstance) {
    writeJson(processFile, { version: 1, pid: prior?.pid ?? null, port, url, dashboardRoot, frameworkRoot: PLUGIN_ROOT, dashboardInstance, startedAt: prior?.startedAt ?? now() });
  }
  if (!options.no_open && process.platform === 'darwin') spawnSync('open', [url], { stdio: 'ignore' });
  process.stdout.write(`RIFF dashboard: ${url}\nShared dashboard with observation triage, independent from Codex or Claude.\n`);
}

export const main = cmdDashboard;
