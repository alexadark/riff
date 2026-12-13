import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { riffVersion, sha } from '../core/cli.mjs';
import { PLUGIN_ROOT } from '../core/paths.mjs';

// Numbered copies of RIFF: <riff home>/versions/<version>/ holds a copy of the riff/ folder and the packages it
// imports. A version folder is never modified after it is written; projects link to one with .riff-cli.
export const HOME_VARIABLE = 'RIFF_HOME';
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export function riffHome() {
  return process.env[HOME_VARIABLE] ? path.resolve(process.env[HOME_VARIABLE]) : path.join(homedir(), '.riff');
}

export function versionsDir() {
  return path.join(riffHome(), 'versions');
}

export function versionDir(version) {
  if (!VERSION_PATTERN.test(String(version))) throw new Error(`invalid RIFF version ${version}`);
  return path.join(versionsDir(), version);
}

export function compareVersions(left, right) {
  const parts = (value) => String(value).split('-')[0].split('.').map(Number);
  const [a, b] = [parts(left), parts(right)];
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index] - b[index];
  return String(left).localeCompare(String(right));
}

export function installedVersions() {
  if (!existsSync(versionsDir())) return [];
  return readdirSync(versionsDir()).filter((name) => VERSION_PATTERN.test(name) && existsSync(path.join(versionsDir(), name, 'bin', 'riff.mjs'))).sort(compareVersions);
}

// The version a RIFF folder announces: the literal its entry point hands to the CLI.
export function versionOf(dir) {
  try { return readFileSync(path.join(dir, 'bin', 'riff.mjs'), 'utf8').match(/^const VERSION = '([^']+)';$/m)?.[1] ?? null; } catch { return null; }
}

export function isInstalledCopy(dir) {
  try { return path.dirname(realpathSync(dir)) === realpathSync(versionsDir()); } catch { return false; }
}

// The version of the installed copy a link resolves to; null for a working checkout or a missing link.
export function installedVersionAt(link) {
  return isInstalledCopy(link) ? versionOf(link) : null;
}

// Files the dashboard's dependency install writes beside its manifest the first time it starts, untracked by the
// source: an installed version that holds them is still the same version.
const GENERATED = new Set(['bun.lock', 'bun.lockb'].map((name) => path.join('dashboard', name)));

// The top-level entries of riff/ that ship: these folders and the plugin manifest folder of each host
// (`.<host>-plugin`). Anything else there (a folder an older version left behind, a local experiment) is an orphan:
// never copied into a version and never part of its content. node_modules is the packages an installed copy carries
// (dependencies()).
export const SHIPPED_ENTRIES = new Set(['agents', 'bin', 'dashboard', 'hooks', 'lib', 'references', 'skills', 'node_modules']);
const PLUGIN_MANIFEST = /^\.[a-z][a-z0-9-]*-plugin$/;

// The dashboard installs its own packages the first time it starts; a version doesn't carry them.
const DASHBOARD_PACKAGES = path.join('dashboard', 'node_modules');

// Whether a path under riff/, relative to it, belongs in an installed version.
export function shipped(relative) {
  if (!relative) return true;
  const parts = relative.split(path.sep);
  if (parts.includes('.DS_Store') || !(SHIPPED_ENTRIES.has(parts[0]) || PLUGIN_MANIFEST.test(parts[0]))) return false;
  return relative !== DASHBOARD_PACKAGES && !relative.startsWith(`${DASHBOARD_PACKAGES}${path.sep}`) && !GENERATED.has(relative);
}

// Files and links under a folder, relative to it, orphans left out (shipped). Dependency folders are copied but not
// compared: they come from the package manager, and two copies of one RIFF version may hold
// different builds of them.
function entries(dir, prefix = '') {
  return readdirSync(path.join(dir, prefix), { withFileTypes: true }).flatMap((entry) => {
    const relative = path.join(prefix, entry.name);
    if (entry.name === 'node_modules' || !shipped(relative)) return [];
    if (entry.isDirectory()) return entries(dir, relative);
    const file = path.join(dir, relative);
    return [`${relative}\0${entry.isSymbolicLink() ? `link:${readlinkSync(file)}` : sha(readFileSync(file))}`];
  });
}

function contentDigest(dir) {
  return sha(entries(dir).sort().join('\n'));
}

// A working checkout keeps the packages RIFF imports beside riff/; an installed copy carries them inside.
function dependencies() {
  if (existsSync(path.join(PLUGIN_ROOT, 'node_modules'))) return [];
  const manifest = path.join(PLUGIN_ROOT, '..', 'package.json');
  const names = existsSync(manifest) ? Object.keys(JSON.parse(readFileSync(manifest, 'utf8')).dependencies ?? {}) : [];
  return names.map((name) => [name, path.join(PLUGIN_ROOT, '..', 'node_modules', name)]).filter(([, dir]) => existsSync(dir));
}

// Copies the running RIFF into its numbered folder. Idempotent; refuses to replace a version whose content differs.
export function installVersion() {
  const version = riffVersion();
  const target = versionDir(version);
  const digest = contentDigest(PLUGIN_ROOT);
  const same = () => contentDigest(target) === digest;
  if (existsSync(target)) {
    if (same()) return { version, dir: target, created: false };
    throw new Error(`RIFF ${version} is already installed in ${target} with different content; installed versions are never overwritten. Raise the version, then run riff install again`);
  }
  mkdirSync(versionsDir(), { recursive: true });
  const temporary = path.join(versionsDir(), `.${version}.tmp-${process.pid}`);
  rmSync(temporary, { recursive: true, force: true });
  cpSync(PLUGIN_ROOT, temporary, { recursive: true, verbatimSymlinks: true, filter: (source) => shipped(path.relative(PLUGIN_ROOT, source)) });
  for (const [name, dir] of dependencies()) cpSync(dir, path.join(temporary, 'node_modules', name), { recursive: true, verbatimSymlinks: true });
  try { renameSync(temporary, target); }
  catch (error) {
    rmSync(temporary, { recursive: true, force: true });
    // Another process installed the same version meanwhile.
    if (existsSync(target) && same()) return { version, dir: target, created: false };
    throw error;
  }
  return { version, dir: target, created: true };
}

// The folder of an installed version; the running version is installed on first use.
export function ensureVersion(version = riffVersion()) {
  const dir = versionDir(version);
  if (existsSync(path.join(dir, 'bin', 'riff.mjs'))) return dir;
  if (version === riffVersion()) return installVersion().dir;
  throw new Error(`RIFF ${version} is not installed in ${versionsDir()}; run riff install from that version first`);
}
