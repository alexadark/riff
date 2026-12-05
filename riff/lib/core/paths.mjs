import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The installed RIFF folder (riff/) and its CLI, two levels above this module.
export const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const CLI_SCRIPT = path.join(PLUGIN_ROOT, 'bin', 'riff.mjs');
export const STATE_DIR = '.riff-data';
export const CODEX_STATE_DIR = '.riff-codex-state';

function isRealDirectory(target) {
  try { return lstatSync(target).isDirectory(); } catch { return false; }
}

// A project keeps its pre-rename state directory until `riff resync` migrates it.
export function stateDirFor(root) {
  if (!isRealDirectory(path.join(root, STATE_DIR)) && isRealDirectory(path.join(root, CODEX_STATE_DIR))) return CODEX_STATE_DIR;
  return STATE_DIR;
}

export const FRAMEWORK_DIR = '.riff-cli';
// Names used before the rename. Migrated projects keep them as compatibility links
// so the dashboard, Codex hooks and skill text keep working during the transition.
export const CODEX_FRAMEWORK_DIR = '.riff-codex';
export const LEGACY_FRAMEWORK_DIR = '.riff';
export const LEGACY_STATE_DIR = '.riff-state';

export function ensureDir(fileOrDir, isFile = false) {
  mkdirSync(isFile ? path.dirname(fileOrDir) : fileOrDir, { recursive: true });
}

export function pathExists(target) {
  try { lstatSync(target); return true; } catch { return false; }
}

export function readJson(file, required = true) {
  if (!existsSync(file)) {
    if (required) throw new Error(`missing ${file}`);
    return null;
  }
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`invalid JSON in ${file}: ${error.message}`);
  }
}

export function writeJson(file, value) {
  ensureDir(file, true);
  const temporary = `${file}.tmp-${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, file);
}

export function frameworkDirFor(root) {
  return stateDirFor(root) === STATE_DIR ? FRAMEWORK_DIR : CODEX_FRAMEWORK_DIR;
}

export function pathsFor(root) {
  const state = stateDirFor(root);
  return {
    root,
    framework: path.join(root, frameworkDirFor(root)),
    riff: path.join(root, state),
    config: path.join(root, state, 'config.json'),
    state: path.join(root, state, 'state.json'),
    events: path.join(root, state, 'events.ndjson'),
    receipts: path.join(root, state, 'receipts'),
    hooks: path.join(root, '.codex', 'hooks.json'),
    roadmap: path.join(root, 'ROADMAP.yaml'),
    project: path.join(root, 'PROJECT.md'),
  };
}
