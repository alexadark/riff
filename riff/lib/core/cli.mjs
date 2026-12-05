import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';

// The entry point owns the version literal and hands it over before any command runs.
let version = null;

export function setVersion(value) {
  version = value;
}

export function riffVersion() {
  return version;
}

// Module names in a folder, sorted: commands, wave subcommands, hook events and doctor checks are found this way.
export function listModules(directory) {
  return readdirSync(directory).filter((name) => name.endsWith('.mjs')).map((name) => name.slice(0, -'.mjs'.length)).sort();
}

export function fail(message, code = 1) {
  process.stderr.write(`RIFF: ${message}\n`);
  process.exit(code);
}

export function run(command, args, options = {}) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options }).trim();
}

export function sha(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function now() {
  return new Date().toISOString();
}

export function quote(value) {
  return `"${String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

export function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\"'\"'")}'`;
}

export function parseOptions(tokens) {
  const options = { _: [] };
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token.startsWith('--')) { options._.push(token); continue; }
    const key = token.slice(2).replaceAll('-', '_');
    const value = tokens[index + 1];
    if (!value || value.startsWith('--')) options[key] = true;
    else { options[key] = value; index += 1; }
  }
  return options;
}

export function optionRequired(options, name) {
  if (!options[name]) throw new Error(`--${name.replaceAll('_', '-')} is required`);
  return options[name];
}

export const clip = (text, size) => { const value = String(text ?? '').replace(/\s+/g, ' ').trim(); return value.length > size ? `${value.slice(0, size - 1)}…` : value; };

export const stripAnsi = (text) => String(text ?? '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

export function executable(name) {
  return spawnSync(name, ['--version'], { stdio: 'ignore' }).status === 0;
}
