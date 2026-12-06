// Replays a scenario once per host integration, in a temporary project with stand-in host binaries.
//
// The host list comes from the files under riff/lib/hosts/<kind>/<host>.mjs, so a new host
// integration is picked up without editing this helper or the tests that use it.
//
// API:
//   hostIntegrations()                      -> [{ name, files: { <kind>: absolute path } }]
//   withHostProject(host, scenario, options) -> the scenario's result, run with one prepared context
//   forEachHost(scenario, options)          -> results in host order; a failure names its host
//
// options: { env: extra environment variables }
//
// The context given to a scenario:
//   host, hosts       this host's name and every host name
//   root, home, bin   the temporary Git project, its HOME and the folder of stand-in binaries
//   env               HOME, <HOST>_HOME, PATH with the stand-ins first, no ambient host session variables
//   run(...args)      runs the RIFF CLI in the project and returns stdout; throws on a non-zero exit
//   spawn(...args)    the same, returning the spawnSync result
//   install(...args)  `riff init` for the project, non-interactive, with extra arguments
//   registeredHooks() hooks the host's project configuration registers: [{ file, event, matcher, command }]
//   callHook(event, input) runs the first registered command for the event as the host would:
//                     { status, stdout, stderr, json }
//   reply(answer)     sets what this host's stand-in answers: { stdout, stderr, status }
//   calls()           the stand-in calls so far: [{ host, args, cwd, input }]
//
// The stand-in for the host under test answers `--version`, logs every other call and replies
// with the answer set through reply() (empty output, exit 0 by default). The other hosts get a
// stand-in that fails like a missing binary, so a test never reaches a real host on the machine.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CLI, fixture, PLUGIN_ROOT, testRiffHome } from './cli.mjs';

export const HOSTS_DIR = path.join(PLUGIN_ROOT, 'lib', 'hosts');

const CALLS = 'calls.ndjson';

export function hostIntegrations(directory = HOSTS_DIR) {
  const hosts = new Map();
  for (const kind of readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()) {
    for (const file of readdirSync(path.join(directory, kind)).filter((name) => name.endsWith('.mjs')).sort()) {
      const name = file.slice(0, -'.mjs'.length);
      if (!hosts.has(name)) hosts.set(name, { name, files: {} });
      hosts.get(name).files[kind] = path.join(directory, kind, file);
    }
  }
  return [...hosts.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const envPrefix = (host) => host.toUpperCase().replace(/[^A-Z0-9]+/g, '_');

const standIn = (host) => `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const dir = path.dirname(process.argv[1]);
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log(${JSON.stringify(`${host} 0.0.0-standin`)}); process.exit(0); }
let input = '';
try { input = fs.readFileSync(0, 'utf8'); } catch { /* no stdin */ }
fs.appendFileSync(path.join(dir, ${JSON.stringify(CALLS)}), JSON.stringify({ host: ${JSON.stringify(host)}, args, cwd: process.cwd(), input }) + '\\n');
const replyFile = path.join(dir, ${JSON.stringify(`${host}.reply.json`)});
const reply = fs.existsSync(replyFile) ? JSON.parse(fs.readFileSync(replyFile, 'utf8')) : {};
if (reply.stdout) process.stdout.write(reply.stdout);
if (reply.stderr) process.stderr.write(reply.stderr);
process.exit(reply.status ?? 0);
`;

const missing = (host) => `#!/bin/sh\necho "${host}: not installed (stand-in for another host)" >&2\nexit 127\n`;

function writeExecutable(file, content) {
  writeFileSync(file, content);
  chmodSync(file, 0o755);
}

function hostEnvironment(root, home, bin, names, extra) {
  const env = { ...process.env };
  // A test run inside a host session must not leak that session's variables into the project.
  for (const key of Object.keys(env)) if (names.some((name) => key.toUpperCase().startsWith(envPrefix(name)))) delete env[key];
  for (const name of names) env[`${envPrefix(name)}_HOME`] = path.join(home, `.${name}`);
  return {
    ...env,
    HOME: home,
    RIFF_IDEAS_FILE: path.join(home, 'ideas.ndjson'),
    RIFF_HOME: testRiffHome(),
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
    ...extra,
  };
}

function jsonFiles(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return jsonFiles(file);
    return entry.isFile() && entry.name.endsWith('.json') ? [file] : [];
  }).sort();
}

function parseJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

export function prepareHostProject(host, options = {}) {
  const names = hostIntegrations().map((entry) => entry.name);
  if (!names.includes(host)) throw new Error(`unknown host integration ${host}; found ${names.join(', ')}`);
  const root = fixture();
  const home = path.join(root, '.home');
  const bin = path.join(home, 'bin');
  mkdirSync(bin, { recursive: true });
  for (const name of names) writeExecutable(path.join(bin, name), name === host ? standIn(name) : missing(name));
  const env = hostEnvironment(root, home, bin, names, options.env ?? {});
  const spawn = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: root, encoding: 'utf8', env });
  const run = (...args) => {
    const result = spawn(...args);
    if (result.status !== 0) throw new Error(`riff ${args.join(' ')} exited ${result.status} on ${host}\n${result.stderr}${result.stdout}`);
    return result.stdout;
  };
  // Each host keeps its project configuration in a folder named after it, such as .<host>/.
  const registeredHooks = () => jsonFiles(path.join(root, `.${host}`)).flatMap((file) => {
    const config = parseJson(readFileSync(file, 'utf8'));
    if (!config || typeof config.hooks !== 'object' || Array.isArray(config.hooks) || !config.hooks) return [];
    return Object.entries(config.hooks).flatMap(([event, groups]) => (Array.isArray(groups) ? groups : []).flatMap((group) => (group.hooks ?? [])
      .filter((hook) => typeof hook.command === 'string' && / hook [a-z-]+/.test(hook.command))
      .map((hook) => ({ file: path.relative(root, file), event, matcher: group.matcher ?? null, command: hook.command }))));
  });
  const callHook = (event, input = {}) => {
    const hook = registeredHooks().find((entry) => entry.event === event);
    if (!hook) throw new Error(`${host} registers no hook for ${event}`);
    const result = spawnSync('/bin/sh', ['-c', hook.command], { cwd: root, encoding: 'utf8', env, input: JSON.stringify(input) });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, json: parseJson(result.stdout) };
  };
  return {
    host,
    hosts: names,
    root,
    home,
    bin,
    env,
    run,
    spawn,
    install: (...args) => run('init', '--project-root', root, '--non-interactive', ...args),
    registeredHooks,
    callHook,
    reply: (answer) => writeFileSync(path.join(bin, `${host}.reply.json`), JSON.stringify(answer)),
    calls: () => {
      const file = path.join(bin, CALLS);
      return existsSync(file) && statSync(file).size ? readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
    },
  };
}

export async function withHostProject(host, scenario, options = {}) {
  return scenario(prepareHostProject(host, options));
}

export async function forEachHost(scenario, options = {}) {
  const results = [];
  for (const { name } of hostIntegrations()) {
    try {
      results.push(await withHostProject(name, scenario, options));
    } catch (error) {
      error.message = `[host ${name}] ${error.message}`;
      throw error;
    }
  }
  return results;
}
