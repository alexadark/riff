import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { clip, now, optionRequired, run } from '../core/cli.mjs';
import { validationTimeoutSeconds } from '../core/config.mjs';
import { storeEvidence } from '../core/evidence.mjs';
import { event } from '../core/events.mjs';
import { candidateTree } from '../core/git.mjs';
import { STATE_DIR } from '../core/paths.mjs';
import { activePhase, saveState } from '../core/state.mjs';
import { discoveryEnrolled } from '../gates.mjs';
import { describeResult, effectiveGuardrails, guardrailPassed, runGuardrail } from '../guardrails.mjs';
import { requireLessons } from '../lessons.mjs';
import { verificationEvidence, writeReport } from '../report.mjs';
import { inside, localPath } from '../safety.mjs';

// Takes a phase id; the wave command reads the state and resolves the phase first.
export const takesPhase = true;

export const usage = { wave: [
    "riff wave validate phase-1 --run --command '[\"npm\",\"test\"]' --paths '[\"src\",\"test\"]'",
    "riff wave validate phase-1 --rerun   (same command, paths and manifest as the last run, restaged)",
    "riff wave validate phase-1 --run ... --timeout-seconds 300   (default 60, or validation.runTimeoutSeconds)",
  ] };

// `npm test` and `npm run test` run the same script, so a guardrail equal to the phase's command runs once.
export function commandKey(argv) {
  const [runner, verb, ...rest] = argv;
  return JSON.stringify(['npm', 'pnpm', 'yarn', 'bun'].includes(runner) && verb === 'test' ? [runner, 'run', 'test', ...rest] : argv);
}

export function packageScriptChange(root, base, command) {
  const [runner, verb, name] = command;
  if (!['npm', 'pnpm', 'yarn', 'bun'].includes(runner) || verb !== 'run' || !name) return null;
  const scriptAt = (spec) => {
    try { return JSON.parse(execFileSync('git', ['show', `${spec}package.json`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })).scripts?.[name] ?? null; } catch { return null; }
  };
  const before = scriptAt(`${base}:`);
  const after = scriptAt(':');
  return before === after ? null : { name, before, after };
}

export function validateCandidate(root, state, phase, options) {
  // --rerun repeats the last executed validation of the phase: same command, paths and manifest, restaged.
  if (options.rerun === true) {
    const last = phase.validation;
    if (!last?.executed || !Array.isArray(last.command) || !Array.isArray(last.allowedPaths)) throw new Error(`no executed validation to rerun for ${phase.id}; run wave validate with --run --command --paths once`);
    options = { ...options, run: true, command: JSON.stringify(last.command), paths: options.paths ?? JSON.stringify(last.allowedPaths), verification: options.verification ?? last.verificationManifest?.path };
    run('git', ['add', '-A', '--', ...JSON.parse(options.paths)], { cwd: root });
  }
  const command = optionRequired(options, 'command');
  const candidate = candidateTree(root);
  if (discoveryEnrolled(root, state) && phase.validation?.status === 'fail') {
    if (phase.validation.candidate === candidate) {
      throw new Error('failed validation on the unchanged candidate; a different command or declaration is not a correction');
    }
    if (options.run !== true || phase.retryCandidate !== phase.validation.candidate) {
      throw new Error('failed validation requires wave retry and an executed check of the corrected candidate; the formal failure is preserved');
    }
  }
  if (discoveryEnrolled(root, state) && phase.retryCandidate && phase.retryCandidate === candidate) {
    throw new Error('targeted correction did not change the candidate; validation remains unchanged');
  }
  if (options.run !== true) {
    if (!['pass', 'fail'].includes(options.status)) throw new Error('--status must be pass or fail');
    state.lastValidation = { phase: phase.id, status: optionRequired(options, 'status'), command, summary: optionRequired(options, 'summary'), candidate, executed: false, at: now() };
    phase.validation = state.lastValidation;
    saveState(root, state);
    return state.lastValidation;
  }
  const argv = JSON.parse(command);
  if (!Array.isArray(argv) || !argv.length || argv.some((arg) => typeof arg !== 'string' || !arg || arg.includes('\0'))) throw new Error('--command must be a JSON argv array');
  const paths = options.paths ? JSON.parse(options.paths) : phase.allowedPaths;
  if (!Array.isArray(paths) || !paths.length || paths.some((entry) => typeof entry !== 'string' || !entry || entry === '.' || path.isAbsolute(entry) || entry.split(/[\\/]/).includes('..'))) throw new Error('validation requires explicit project-relative --paths JSON array');
  paths.forEach((entry) => localPath(root, entry));
  const base = phase.baseCommit;
  if (!base) throw new Error('resume this legacy phase with --reason to establish its baseline before validation');
  const changed = execFileSync('git', ['diff', '--name-only', '-z', base, candidate], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  const outside = changed.filter((file) => !paths.some((entry) => inside(path.resolve(root, entry), path.resolve(root, file))));
  if (outside.length) throw new Error(`candidate exceeds declared scope: ${outside.join(', ')}`);
  // Unstaged edits (often a formatter run on a whole folder) would make the check differ from the candidate.
  const unstaged = run('git', ['diff', '--name-only'], { cwd: root }).split('\n').filter(Boolean);
  if (unstaged.length) throw new Error(`unstaged changes to tracked files: ${unstaged.slice(0, 20).join(', ')}${unstaged.length > 20 ? ` (+${unstaged.length - 20} more)` : ''}. Stage the ones that belong to the phase and restore the others (git restore <file>)`);
  const visual = options.verification ? verificationEvidence(root, options.verification, candidate) : undefined;
  const timeoutSeconds = validationTimeoutSeconds(root, options);
  const lessons = requireLessons(root, base, candidate, { run: true, timeoutSeconds });
  phase.validation = null;
  state.lastValidation = null;
  saveState(root, state);
  const observed = spawnSync(argv[0], argv.slice(1), { cwd: root, encoding: 'utf8', timeout: timeoutSeconds * 1000, maxBuffer: 8 * 1024 * 1024 });
  const output = `${observed.stdout ?? ''}${observed.stderr ?? ''}`.replace(/\b(?:sk-proj-|(?:sk|rk)_live_|gh[pousr]_)[A-Za-z0-9_-]+\b/g, '[REDACTED]');
  // The project's own guardrails run whatever command the phase chose; the base commit's list wins.
  const guardrails = (effectiveGuardrails(root, base) ?? []).filter((entry) => commandKey(entry.command) !== commandKey(argv));
  const guarded = guardrails.map((entry) => runGuardrail(root, entry, timeoutSeconds)).map(({ findings, ...result }) => {
    // The argv is pinned by the base commit, but a package script is read from the candidate: show when the phase changed it.
    const script = packageScriptChange(root, base, result.command);
    return script ? { ...result, scriptChanged: script, summary: `${result.summary}; its package script changed in this phase (${clip(script.before ?? '(none)', 120)} -> ${clip(script.after ?? '(none)', 120)})` } : result;
  });
  const blocking = guarded.filter((result) => !guardrailPassed(result));
  let unchanged = candidateTree(root) === candidate;
  try { run('git', ['diff', '--exit-code'], { cwd: root }); } catch { unchanged = false; }
  const status = observed.status === 0 && !observed.error && unchanged && !blocking.length ? 'pass' : 'fail';
  const timedOut = observed.error?.code === 'ETIMEDOUT';
  const commandSummary = !unchanged ? 'Validation changed the candidate; stage and validate the corrected tree.' : timedOut ? `Command exceeded ${timeoutSeconds} s and was stopped; raise --timeout-seconds or validation.runTimeoutSeconds in ${STATE_DIR}/config.json` : observed.error?.message ?? `Command exited ${observed.status ?? observed.signal}`;
  const summary = blocking.length ? `${commandSummary}; guardrail ${blocking.map((result) => `${result.name} ${result.status}: ${result.summary}`).join('; guardrail ')}` : commandSummary;
  const validation = { phase: phase.id, status, command: argv, summary, candidate, executed: true, output, at: now(), allowedPaths: paths, changedPaths: changed, exitCode: observed.status };
  if (guarded.length) validation.guardrails = guarded;
  if (lessons.length) validation.lessons = lessons;
  if (visual) validation.verificationManifest = { path: String(options.verification), hash: visual.hash };
  if (phase.verificationRequired && (!visual || visual.manifest.steps.some((step) => step.status !== 'pass'))) validation.status = 'fail';
  validation.verification = writeReport(root, { title: phase.title, phase: phase.id, candidate, validation, evidence: visual, steps: phase.verificationRequired && !visual ? [{ name: 'Required verification', status: 'unverified', observed: 'No verification manifest was supplied.' }] : [] });
  validation.evidence = storeEvidence(root, 'validation', Buffer.from(JSON.stringify(validation)));
  phase.allowedPaths = paths;
  phase.validation = validation;
  if (discoveryEnrolled(root, state)) phase.retryCandidate = null;
  state.lastValidation = validation;
  saveState(root, state);
  event(root, 'validation', { phase: phase.id, status: validation.status, candidate, report: validation.verification.path });
  return validation;
}

export function main({ root, state, options, id, phase }) {
  activePhase(state, phase);
  const validation = validateCandidate(root, state, phase, options);
  process.stdout.write(`Validation ${validation.status} recorded for ${id}.\n${validation.status === 'fail' && validation.summary ? `${validation.summary}\n` : ''}${(validation.guardrails ?? []).map((result) => `Guardrail ${describeResult(result)}\n`).join('')}${validation.verification ? `Report: ${path.join(root, validation.verification.path)}\n` : 'Declaration only; use --run for completion evidence.\n'}`);
  if (validation.status === 'fail') process.exitCode = 1;
}
