import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

// A project's own lint, type and test commands, recorded once in a committed file and run by every
// `wave validate --run` beside the phase's command. A check already red when recorded keeps its findings
// as a baseline: only a finding outside it fails.
export const GUARDRAILS_FILE = 'guardrails.json';
const KINDS = ['lint', 'types', 'test'];
const NAME = /^[a-z0-9][a-z0-9:._-]{0,39}$/;
const OUTPUT_TAIL = 4000;
const SECRET = /\b(?:sk-proj-|(?:sk|rk)_live_|gh[pousr]_)[A-Za-z0-9_-]+\b/g;
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
// A shell reports a command it can't find with 127 and one of these lines.
const MISSING = /command not found|not recognized as an internal or external command|No such file or directory.*(?:spawn|exec)|ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL.*not found/i;
const PROMPT = /(?:\?\s*(?:\((?:y\/n|yes\/no)\)|\[[yn]\/[yn]\])?|\((?:y\/n|yes\/no)\)|\[[yn]\/[yn]\]|press (?:any key|enter)[^\n]*)\s*$/i;
const NO_TTY = /not a tty|isn't a tty|raw mode is not supported|ERR_TTY|inappropriate ioctl for device|stdin is not a terminal/i;
const FINDING = /\b(?:error|errors|fail|failed|failing|failure|warning|not ok)\b|[✖✗×]|[\w@./-]+\.[A-Za-z]{1,10}[:(]\d+/i;

const isArgv = (value) => Array.isArray(value) && value.length > 0 && value.every((arg) => typeof arg === 'string' && arg && !arg.includes('\0'));
const clipTail = (text) => (text.length > OUTPUT_TAIL ? `…${text.slice(-OUTPUT_TAIL)}` : text);

// Lines that wrap or total the findings rather than state one: package-manager wrappers, script echoes and tallies.
const WRAPPER = /^(?:npm (?:ERR!|error|warn)|> |ELIFECYCLE|error Command failed|info Visit|[✖✗×] # problems?\b|(?:#|ℹ) (?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\b|(?:Tests?|Test Files|Suites?):? .*\b(?:passed|failed|total)\b|Found # errors?\b|# (?:passing|failing|pending)\b)/i;
const FILE_HEADER = /^(?:<root>\/)?[^\s:]+\.[A-Za-z]{1,10}$/;
const POSITION = /[\w@./-]+\.[A-Za-z]{1,10}[:(]\d+/;

// What each line says, without what moves between runs: positions, counts, durations, timestamps, colors
// and the checkout path. Repeated lines stay repeated, so a third identical error is a new one.
export function findingsOf(output, root) {
  const found = [];
  const text = root ? String(output).split(root).join('<root>') : String(output);
  let file = null;
  for (const raw of text.replace(ANSI, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    // Tools such as ESLint print the file once, then its findings indented below it.
    if (!/^\s/.test(raw) && FILE_HEADER.test(line)) { file = line; continue; }
    if (!/^\s/.test(raw) && !FINDING.test(line)) file = null;
    if (!FINDING.test(line)) continue;
    const key = line
      .replace(/\b\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?/g, '<time>')
      .replace(/\d+(?:\.\d+)?\s?(?:ms|s)\b/g, '#').replace(/\b\d+\b/g, '#')
      .replace(/# ([a-z]+?)s\b/gi, '# $1').replace(/\s+/g, ' ').slice(0, 300);
    if (WRAPPER.test(key)) continue;
    found.push(file && /^\s/.test(raw) && !POSITION.test(line) ? `${file} ${key}` : key);
  }
  return found;
}

// The findings of `after` that `before` doesn't account for, counting repeats.
function unaccounted(before, after) {
  const left = new Map();
  for (const line of before) left.set(line, (left.get(line) ?? 0) + 1);
  return after.filter((line) => {
    const count = left.get(line) ?? 0;
    if (count) left.set(line, count - 1);
    return !count;
  });
}

function validateEntry(entry, where = GUARDRAILS_FILE) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`${where}: each guardrail is an object with name and command`);
  if (typeof entry.name !== 'string' || !NAME.test(entry.name)) throw new Error(`${where}: guardrail name must be short lowercase text, such as lint, types or test`);
  if (!isArgv(entry.command)) throw new Error(`${where}: guardrail ${entry.name} command must be an argv array, run without a shell`);
  if (entry.timeoutSeconds !== undefined && !(Number(entry.timeoutSeconds) > 0)) throw new Error(`${where}: guardrail ${entry.name} timeoutSeconds must be a positive number`);
  const baseline = entry.baseline;
  if (baseline !== undefined && !(baseline?.status === 'red' && Array.isArray(baseline.findings)) && baseline?.status !== 'unreadable') throw new Error(`${where}: guardrail ${entry.name} baseline must be { status: "red", findings: [...] } or { status: "unreadable" }`);
  return entry;
}

export function parseGuardrails(text, where = GUARDRAILS_FILE) {
  let data;
  try { data = JSON.parse(text); } catch (error) { throw new Error(`${where}: invalid JSON: ${error.message}`); }
  const list = Array.isArray(data) ? data : data?.guardrails;
  if (!Array.isArray(list)) throw new Error(`${where}: expected { "guardrails": [...] }`);
  const names = new Set();
  for (const entry of list) {
    validateEntry(entry, where);
    if (names.has(entry.name)) throw new Error(`${where}: guardrail ${entry.name} is listed twice`);
    names.add(entry.name);
  }
  return list;
}

export function readGuardrails(root) {
  const file = path.join(root, GUARDRAILS_FILE);
  return existsSync(file) ? parseGuardrails(readFileSync(file, 'utf8')) : null;
}

// The file as Git holds it in a commit (`base`) or the index (`:`); null when absent there.
function guardrailsAt(root, spec) {
  let text;
  try { text = execFileSync('git', ['show', `${spec}${GUARDRAILS_FILE}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
  return parseGuardrails(text, `${GUARDRAILS_FILE} at ${spec === ':' ? 'the candidate' : spec.slice(0, 12)}`);
}

// The base commit's entries win, so a phase can't weaken or drop one; a guardrail the phase adds runs too.
// The list the base commit holds, which a phase can't change: a verify line equal to one of them needs no red run.
export const baseGuardrails = (root, base) => (base ? guardrailsAt(root, `${base}:`) ?? [] : []);

// A check red when recorded without one readable finding can't tell a new failure from the old one.
export const unreadableBaseline = (entry) => entry.baseline?.status === 'unreadable' || (entry.baseline?.status === 'red' && !entry.baseline.findings?.length);

export function effectiveGuardrails(root, base) {
  const before = base ? guardrailsAt(root, `${base}:`) : null;
  const after = guardrailsAt(root, ':');
  if (!before && !after) return null;
  const merged = new Map((before ?? []).map((entry) => [entry.name, entry]));
  for (const entry of after ?? []) if (!merged.has(entry.name)) merged.set(entry.name, entry);
  return [...merged.values()];
}

function packageRunner(root) {
  if (existsSync(path.join(root, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(path.join(root, 'yarn.lock'))) return 'yarn';
  if (existsSync(path.join(root, 'bun.lockb')) || existsSync(path.join(root, 'bun.lock'))) return 'bun';
  return 'npm';
}

// Commands that change files or never end are not checks.
const changesOrWaits = (text) => /(?:^|[^a-z])(?:fix|format|write|watch|dev|serve|start)(?:[^a-z]|$)/.test(text.toLowerCase());
const kindOf = (text) => {
  const value = text.toLowerCase();
  if (changesOrWaits(value)) return null;
  if (/\b(?:typecheck|type-check|check-types|check:types|types|tsc|mypy|pyright|vue-tsc|svelte-check)\b/.test(value)) return 'types';
  if (/\b(?:lint|eslint|ruff|flake8|pylint|biome|stylelint|clippy|golangci-lint)\b/.test(value)) return 'lint';
  if (/\b(?:test|tests|vitest|jest|pytest|mocha|playwright|node --test|go test|cargo test)\b/.test(value)) return 'test';
  return null;
};

// Commands the project already wrote down, by kind, the first source winning: package scripts, Makefile, CI.
export function detectGuardrails(root) {
  const found = new Map();
  const add = (kind, command, source) => { if (kind && !found.has(kind)) found.set(kind, { name: kind, command, source }); };
  const pkgFile = path.join(root, 'package.json');
  if (existsSync(pkgFile)) {
    let scripts = {};
    try { scripts = JSON.parse(readFileSync(pkgFile, 'utf8')).scripts ?? {}; } catch { /* unreadable package.json detects nothing */ }
    const runner = packageRunner(root);
    for (const [name, body] of Object.entries(scripts)) {
      if (typeof body !== 'string' || /no test specified/.test(body)) continue;
      const kind = kindOf(name);
      // A script counts by its name, not because its body mentions a tool, and only when it changes nothing.
      if (kind && !changesOrWaits(body)) add(kind, [runner, 'run', name], `package.json scripts.${name}`);
    }
  }
  const makefile = ['Makefile', 'makefile', 'GNUmakefile'].map((name) => path.join(root, name)).find(existsSync);
  if (makefile) {
    for (const match of readFileSync(makefile, 'utf8').matchAll(/^([A-Za-z][\w-]*)\s*:(?!=)/gm)) add(kindOf(match[1]), ['make', match[1]], `${path.basename(makefile)} target ${match[1]}`);
  }
  const workflows = path.join(root, '.github', 'workflows');
  if (existsSync(workflows)) {
    for (const name of readdirSync(workflows).filter((file) => /\.ya?ml$/.test(file)).sort()) {
      let doc;
      try { doc = YAML.parse(readFileSync(path.join(workflows, name), 'utf8')); } catch { continue; }
      for (const job of Object.values(doc?.jobs ?? {})) {
        for (const step of job?.steps ?? []) {
          const line = typeof step?.run === 'string' ? step.run.trim() : '';
          // Only a single plain command: anything a shell must interpret is left to the user's list.
          if (!line || /[\n;&|<>$`'"\\*(){}]/.test(line)) continue;
          add(kindOf(line), line.split(/\s+/), `.github/workflows/${name}: ${line}`);
        }
      }
    }
  }
  return KINDS.flatMap((kind) => (found.has(kind) ? [found.get(kind)] : []));
}

// Runs one guardrail without a terminal: stdin is closed and CI=1 keeps watch modes and prompts away.
export function runGuardrail(root, entry, defaultTimeoutSeconds) {
  const timeoutSeconds = Number(entry.timeoutSeconds) > 0 ? Number(entry.timeoutSeconds) : defaultTimeoutSeconds;
  const started = Date.now();
  // Its own process group, so a timeout also stops what it started (a server behind npm run, a watcher).
  const observed = spawnSync(entry.command[0], entry.command.slice(1), { cwd: root, encoding: 'utf8', timeout: timeoutSeconds * 1000, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', env: { ...process.env, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' } });
  if (observed.pid && process.platform !== 'win32') { try { process.kill(-observed.pid, 'SIGKILL'); } catch { /* the group already ended */ } }
  const output = `${observed.stdout ?? ''}${observed.stderr ?? ''}`.replace(SECRET, '[REDACTED]');
  const base = { name: entry.name, command: entry.command, exitCode: observed.status, seconds: Math.round((Date.now() - started) / 100) / 10, output: clipTail(output) };
  const lastLine = output.replace(ANSI, '').trimEnd().split(/\r?\n/).pop() ?? '';
  if (observed.error?.code === 'ENOENT' || (observed.status === 127 && MISSING.test(output))) {
    return { ...base, status: 'missing', summary: `${observed.error ? entry.command[0] : 'a tool it calls'} is not installed or not on PATH; install it or remove the guardrail from ${GUARDRAILS_FILE}` };
  }
  const timedOut = observed.error?.code === 'ETIMEDOUT';
  // A failing check may end on a question ("Did you mean …?"); only a stopped wait or a missing terminal is a prompt.
  if ((timedOut && PROMPT.test(lastLine)) || (observed.status !== 0 && NO_TTY.test(output))) {
    return { ...base, status: 'interactive', summary: `waited for input${lastLine ? ` ("${lastLine.slice(-120)}")` : ''}; give it a non-interactive command in ${GUARDRAILS_FILE}` };
  }
  if (timedOut) return { ...base, status: 'timeout', summary: `exceeded ${timeoutSeconds} s and was stopped; raise its timeoutSeconds in ${GUARDRAILS_FILE}` };
  if (observed.error) return { ...base, status: 'fail', summary: observed.error.message };
  const findings = findingsOf(output, root);
  if (observed.status === 0) {
    const cleared = entry.baseline?.findings?.length ? `; its ${entry.baseline.findings.length} recorded finding(s) are no longer there: record it again to clear them` : unreadableBaseline(entry) ? '; it was red when recorded: record it again to clear that' : '';
    return { ...base, status: 'pass', summary: `passed${cleared}` };
  }
  if (unreadableBaseline(entry)) {
    return { ...base, status: 'fail', findings, newFindings: findings, summary: `exited ${observed.status ?? observed.signal}; it was red when recorded with no readable finding (unreadable), so no failure of it is a known one: fix it or record a command whose output names its findings` };
  }
  if (entry.baseline?.status === 'red') {
    const fresh = unaccounted(entry.baseline.findings, findings);
    const known = new Set(entry.baseline.findings);
    const still = findings.filter((line) => known.has(line));
    // A red run that shows none of the recorded findings failed another way.
    if (!findings.length) return { ...base, status: 'fail', findings, summary: `exited ${observed.status ?? observed.signal} without the findings recorded when it was already red; it failed another way` };
    if (!fresh.length) return { ...base, status: 'known', findings, knownFindings: still, summary: `already red when recorded; ${still.length || 'its'} known finding(s) remain and no new one` };
    return { ...base, status: 'fail', findings, newFindings: fresh, knownFindings: still, summary: `${fresh.length} new finding(s) beside the ${still.length} known` };
  }
  return { ...base, status: 'fail', findings, newFindings: findings, summary: `exited ${observed.status ?? observed.signal}${findings.length ? ` with ${findings.length} finding(s)` : ''}` };
}

export const guardrailPassed = (result) => result.status === 'pass' || result.status === 'known';

// Recording runs each command once on the current tree; one that can't run is left out with its reason.
export function recordGuardrails(root, list, defaultTimeoutSeconds, at) {
  const kept = [];
  const notes = [];
  for (const entry of list) {
    const { baseline, ...clean } = entry;
    const result = runGuardrail(root, clean, defaultTimeoutSeconds);
    if (['missing', 'timeout', 'interactive'].includes(result.status)) {
      notes.push(`${entry.name}: ${result.summary}; not recorded`);
      continue;
    }
    if (result.status === 'pass') {
      kept.push(clean);
      notes.push(`${entry.name}: passes`);
    } else {
      const findings = result.findings ?? [];
      if (!findings.length) {
        kept.push({ ...clean, baseline: { status: 'unreadable', exitCode: result.exitCode, at } });
        notes.push(`${entry.name}: red when recorded with no readable finding; recorded as unreadable, it fails every validation until it passes`);
      } else {
        kept.push({ ...clean, baseline: { status: 'red', exitCode: result.exitCode, findings, at } });
        notes.push(`${entry.name}: already red when recorded, ${findings.length} finding(s) kept as its baseline; only a new one fails`);
      }
    }
  }
  return { kept, notes };
}

export function describeResult(result) {
  const lines = [`${result.name}: ${result.status} (${result.command.join(' ')}): ${result.summary}`];
  for (const line of (result.newFindings ?? []).slice(0, 20)) lines.push(`  new: ${line}`);
  for (const line of (result.knownFindings ?? []).slice(0, 20)) lines.push(`  known: ${line}`);
  return lines.join('\n');
}
