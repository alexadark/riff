import { spawnSync } from 'node:child_process';
import { accessSync, constants, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { now } from './core/cli.mjs';
import { event } from './core/events.mjs';
import { candidateTree } from './core/git.mjs';
import { saveState } from './core/state.mjs';
import { inside } from './safety.mjs';

// A `verify` line of a phase is a command when its first word resolves to an executable on PATH or to an
// executable file of the project. It is split into arguments with quotes honored and run without a shell, so
// a line that needs a shell (pipes, redirections, globs, variables) is left to the agent like prose.
// The red run of a phase lives in its state record, under the lazily added key `expectRed`.

const OUTPUT_TAIL = 4000;
const SECRET = /\b(?:sk-proj-|(?:sk|rk)_live_|gh[pousr]_)[A-Za-z0-9_-]+\b/g;
const SHELL = new Set(['|', '&', ';', '<', '>', '(', ')', '$', '`', '*', '?']);

// Splits a line as a POSIX shell would split plain words, without expanding anything.
function splitCommand(text) {
  const argv = [];
  let word = null;
  let quote = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote === "'") {
      if (char === "'") quote = null; else word += char;
    } else if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === '\\' && ['"', '\\', '$', '`'].includes(text[index + 1])) { word += text[index + 1]; index += 1; }
      else if (char === '$' || char === '`') return { argv: null, reason: `shell syntax ${char} inside double quotes; a shell would expand it` };
      else word += char;
    } else if (/\s/.test(char)) {
      if (word !== null) { argv.push(word); word = null; }
    } else if (char === "'" || char === '"') {
      quote = char;
      word ??= '';
    } else if (char === '\\') {
      if (index + 1 < text.length) { word = (word ?? '') + text[index + 1]; index += 1; }
    } else if (SHELL.has(char) || (char === '~' && word === null)) {
      return { argv: null, reason: `shell syntax ${char}; RIFF runs a verify line without a shell` };
    } else word = (word ?? '') + char;
  }
  if (quote) return { argv: null, reason: `unclosed ${quote} quote` };
  if (word !== null) argv.push(word);
  return argv.length ? { argv } : { argv: null, reason: 'empty line' };
}

const listings = new Map();
function listing(directory) {
  if (!listings.has(directory)) {
    try { listings.set(directory, new Set(readdirSync(directory))); } catch { listings.set(directory, new Set()); }
  }
  return listings.get(directory);
}

function runnable(file) {
  try { return statSync(file).isFile() && (accessSync(file, constants.X_OK), true); } catch { return false; }
}

// The file a first word runs, compared with the exact case of the directory listing: on a filesystem that
// ignores case, `Open` or `Test` at the start of a sentence must not resolve to a tool.
function resolveExecutable(root, name) {
  if (name.includes('/') || name.includes(path.sep)) {
    const file = path.resolve(root, name);
    if (!inside(root, file)) return null;
    return listing(path.dirname(file)).has(path.basename(file)) && runnable(file) ? file : null;
  }
  const extensions = process.platform === 'win32' ? ['', ...String(process.env.PATHEXT ?? '.EXE;.CMD;.BAT').toLowerCase().split(';')] : [''];
  for (const directory of String(process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const file = path.join(directory, `${name}${extension}`);
      if (listing(directory).has(`${name}${extension}`) && runnable(file)) return file;
    }
  }
  return null;
}

// { line, argv, file } for a command, { line, argv: null, reason } for a line the agent checks.
export function classifyVerifyLine(root, line) {
  const text = String(line).trim().replace(/^`([^`]+)`$/, '$1').trim();
  const { argv, reason } = splitCommand(text);
  if (!argv) return { line, argv: null, reason };
  // A sentence ends with a word and a period; a command rarely does.
  if (argv.length >= 3 && /[A-Za-z]\.$/.test(text)) return { line, argv: null, reason: 'reads as a sentence' };
  const file = resolveExecutable(root, argv[0]);
  if (!file) return { line, argv: null, reason: `${argv[0]} is not an executable on PATH or of the project` };
  return { line, argv, file };
}

export const classifyVerifyLines = (root, lines) => (lines ?? []).map((line) => classifyVerifyLine(root, line));

// Runs one command line without a shell and without a terminal; a timeout stops its whole process group.
export function runVerifyCommand(root, entry, timeoutSeconds) {
  const started = Date.now();
  const program = entry.argv[0].includes('/') ? entry.file : entry.argv[0];
  const observed = spawnSync(program, entry.argv.slice(1), { cwd: root, encoding: 'utf8', timeout: timeoutSeconds * 1000, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  if (observed.pid && process.platform !== 'win32') { try { process.kill(-observed.pid, 'SIGKILL'); } catch { /* the group already ended */ } }
  const output = `${observed.stdout ?? ''}${observed.stderr ?? ''}`.replace(SECRET, '[REDACTED]');
  const base = { line: entry.line, command: entry.argv, exitCode: observed.status, seconds: Math.round((Date.now() - started) / 100) / 10, output: output.length > OUTPUT_TAIL ? `…${output.slice(-OUTPUT_TAIL)}` : output };
  if (observed.error?.code === 'ETIMEDOUT') return { ...base, status: 'timeout', summary: `exceeded ${timeoutSeconds} s and was stopped; raise --timeout-seconds or validation.runTimeoutSeconds` };
  if (observed.error) return { ...base, status: 'fail', summary: observed.error.message };
  return { ...base, status: observed.status === 0 ? 'pass' : 'fail', summary: `exited ${observed.status ?? observed.signal}` };
}

// Before the work: runs every command line of the frozen contract and records which ones fail. A line seen
// failing once stays seen failing, so running it again after the proving test was fixed loses nothing.
export function recordExpectRed(root, state, phase, timeoutSeconds) {
  const lines = classifyVerifyLines(root, phase.verify);
  const results = lines.filter((entry) => entry.argv).map((entry) => runVerifyCommand(root, entry, timeoutSeconds));
  const red = [...new Set([...(phase.expectRed?.red ?? []), ...results.filter((result) => result.status === 'fail').map((result) => result.line)])];
  phase.expectRed = {
    at: now(),
    candidate: candidateTree(root),
    lines: results.map(({ output, ...result }) => result),
    red,
    agent: lines.filter((entry) => !entry.argv).map(({ line, reason }) => ({ line, reason })),
  };
  saveState(root, state);
  event(root, 'expect_red', { phase: phase.id, red: red.length, commands: results.length });
  return { lines, results, record: phase.expectRed };
}

// Why a command line may count at validation: seen failing before the work, a recorded project guardrail,
// or a reason given with --already-green. Lines with none of these are returned as refused.
export function proofsFor(phase, commands, isGuardrail, alreadyGreen) {
  const red = new Set(phase.expectRed?.red ?? []);
  const proofs = new Map();
  const refused = [];
  for (const entry of commands) {
    if (red.has(entry.line)) proofs.set(entry.line, 'seen-red');
    else if (isGuardrail(entry.argv)) proofs.set(entry.line, 'guardrail');
    else if (alreadyGreen) proofs.set(entry.line, 'already-green');
    else refused.push(entry.line);
  }
  return { proofs, refused };
}
