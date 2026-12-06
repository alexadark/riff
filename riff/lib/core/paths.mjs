import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OLD_FRAMEWORK_DIR, OLD_STATE_DIR } from '../install/migrate.mjs';

// The installed RIFF folder (riff/) and its CLI, two levels above this module.
export const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const CLI_SCRIPT = path.join(PLUGIN_ROOT, 'bin', 'riff.mjs');
export const STATE_DIR = '.riff-data';

function isRealDirectory(target) {
  try { return lstatSync(target).isDirectory(); } catch { return false; }
}

// A project keeps the state directory of its old name until `riff resync` or `riff relink` moves it.
export function stateDirFor(root) {
  if (!isRealDirectory(path.join(root, STATE_DIR)) && isRealDirectory(path.join(root, OLD_STATE_DIR))) return OLD_STATE_DIR;
  return STATE_DIR;
}

export const FRAMEWORK_DIR = '.riff-cli';
// Names of the original RIFF framework, whose projects are foreign and never changed.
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

// Characters that may stand right before and right after a path written in a note: spaces, quotes, backquotes,
// brackets and punctuation. A dot after the path counts only when the path ends there (`a.txt.` but not `a.txt.bak`).
const BEFORE_PATH = /[\s`'"([{<,;]/;
const AFTER_PATH = /[\s`'")\]}>,;:!?]/;

// Whether `note` names `file` as a whole path: `a.txt` is named in "see `a.txt`." but not in "data.txt",
// "docs/a.txt" or "a.txt.bak". A contract decision explains the files its note names this way; the stop commands
// (wave/park.mjs) and the pilot (pilot/table.mjs) both decide through this function.
export function namesPath(note, file) {
  const text = String(note ?? '');
  const target = String(file ?? '');
  if (!target) return false;
  for (let at = text.indexOf(target); at !== -1; at = text.indexOf(target, at + 1)) {
    const before = at === 0 ? '' : text[at - 1];
    const end = at + target.length;
    const after = text[end] ?? '';
    const ends = after === '' || AFTER_PATH.test(after) || (after === '.' && (end + 1 === text.length || AFTER_PATH.test(text[end + 1])));
    if ((before === '' || BEFORE_PATH.test(before)) && ends) return true;
  }
  return false;
}

export function frameworkDirFor(root) {
  return stateDirFor(root) === STATE_DIR ? FRAMEWORK_DIR : OLD_FRAMEWORK_DIR;
}

// The RIFF folder a project runs: where its framework link resolves, an installed version or a working checkout.
export function frameworkTarget(root) {
  try { return realpathSync(path.join(root, frameworkDirFor(root))); } catch { return null; }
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
    // Reviewer counts and timeout exclusions written while the state lock was busy, one file each (riff/lib/run.mjs).
    runUpdates: path.join(root, state, 'pending-run-updates'),
    hooks: path.join(root, '.codex', 'hooks.json'),
    roadmap: path.join(root, 'ROADMAP.yaml'),
    project: path.join(root, 'PROJECT.md'),
  };
}
