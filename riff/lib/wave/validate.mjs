import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { clip, now, optionRequired, run, sha } from '../core/cli.mjs';
import { validationTimeoutSeconds } from '../core/config.mjs';
import { storeEvidence } from '../core/evidence.mjs';
import { event } from '../core/events.mjs';
import { candidateTree } from '../core/git.mjs';
import { withLock } from '../core/lock.mjs';
import { STATE_DIR } from '../core/paths.mjs';
import { activePhase, phaseById, readState, saveState } from '../core/state.mjs';
import { discoveryEnrolled } from '../gates.mjs';
import { baseGuardrails, describeResult, effectiveGuardrails, guardrailPassed, runGuardrail } from '../guardrails.mjs';
import { requireLessons } from '../lessons.mjs';
import { verificationEvidence, writeReport } from '../report.mjs';
import { inside, localPath } from '../safety.mjs';
import { awaitJob, beginJob, detachedJob, latestJob, relayJob } from '../run.mjs';
import { classifyVerifyLines, proofsFor, recordExpectRed, runVerifyCommand } from '../verify-commands.mjs';

// Takes a phase id; the wave command reads the state and resolves the phase first.
export const takesPhase = true;

// Takes the state lock itself: a validation run (--run, --rerun) is a detached job that holds the lock in its own
// process, so a caller that dies while it runs leaves no lock behind (riff/lib/run.mjs, detached jobs).
export const unlocked = true;

export const usage = { wave: [
    "riff wave validate phase-1 --run --command '[\"npm\",\"test\"]' --paths '[\"src\",\"test\"]'",
    "riff wave validate phase-1 --rerun   (same command, paths and manifest as the last run, restaged)",
    "riff wave validate phase-1 --run ... --timeout-seconds 300   (default 60, or validation.runTimeoutSeconds)",
    "riff wave validate phase-1 --expect-red   (before the work: runs the verify lines and records those seen failing)",
    "riff wave validate phase-1 --run --already-green REASON   (why a verify line could not fail before the work)",
    "riff wave validate phase-1 --status pass|fail --summary \"...\"   (records a check that was not run here)",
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
    if (!last?.executed || !(Array.isArray(last.command) || Array.isArray(last.verify)) || !Array.isArray(last.allowedPaths)) throw new Error(`no executed validation to rerun for ${phase.id}; run wave validate with --run --command --paths once`);
    options = { ...options, run: true, paths: options.paths ?? JSON.stringify(last.allowedPaths), verification: options.verification ?? last.verificationManifest?.path };
    // A run of the verify lines repeats as one, with the reason it gave for lines already green.
    if (Array.isArray(last.verify)) options.already_green ??= last.alreadyGreen?.reason;
    else options.command = JSON.stringify(last.command);
    run('git', ['add', '-A', '--', ...JSON.parse(options.paths)], { cwd: root });
  }
  // --run without --command runs the command lines of the contract frozen at activation.
  const verifyRun = options.run === true && options.command === undefined;
  if (options.already_green !== undefined && !verifyRun) throw new Error('--already-green applies to --run without --command');
  if (options.already_green === true || (verifyRun && options.already_green !== undefined && !String(options.already_green).trim())) throw new Error('--already-green needs a reason: why a verify line could not fail before the work');
  const command = verifyRun ? null : optionRequired(options, 'command');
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
  const argv = verifyRun ? null : JSON.parse(command);
  if (!verifyRun && (!Array.isArray(argv) || !argv.length || argv.some((arg) => typeof arg !== 'string' || !arg || arg.includes('\0')))) throw new Error('--command must be a JSON argv array');
  const contract = verifyRun ? classifyVerifyLines(root, phase.verify) : [];
  const commands = contract.filter((entry) => entry.argv);
  if (verifyRun && !commands.length) throw new Error(`no verify line of ${phase.id} is a command; pass --command '["..."]' with the check to run`);
  const paths = options.paths ? JSON.parse(options.paths) : phase.allowedPaths;
  if (!Array.isArray(paths) || !paths.length || paths.some((entry) => typeof entry !== 'string' || !entry || entry === '.' || path.isAbsolute(entry) || entry.split(/[\\/]/).includes('..'))) throw new Error('validation requires explicit project-relative --paths JSON array');
  paths.forEach((entry) => localPath(root, entry));
  const base = phase.baseCommit;
  if (!base) throw new Error('resume this legacy phase with --reason to establish its baseline before validation');
  // The base commit's guardrail entries win over the candidate's.
  const guardrailList = effectiveGuardrails(root, base) ?? [];
  let proofs = new Map();
  if (verifyRun) {
    const pinned = new Set(baseGuardrails(root, base).map((entry) => commandKey(entry.command)));
    const checked = proofsFor(phase, commands, (args) => pinned.has(commandKey(args)), options.already_green);
    if (checked.refused.length) throw new Error(`verify line(s) never seen failing: ${checked.refused.map((line) => JSON.stringify(line)).join(', ')}. Run riff wave validate ${phase.id} --expect-red before the work, or pass --already-green REASON to record why a line could not fail`);
    proofs = checked.proofs;
  }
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
  // A command equal to a guardrail already red at the base commit runs once as that guardrail, so its known findings
  // still apply. An entry added by the candidate gives no tolerance, as for the proof exemption.
  const baseList = baseGuardrails(root, base);
  const asGuardrail = (args) => baseList.find((entry) => entry.baseline && commandKey(entry.command) === commandKey(args)) ?? null;
  const phaseGuardrailEntry = verifyRun ? null : asGuardrail(argv);
  let observed;
  let output;
  let phaseGuardrail = null;
  let verifyResults = [];
  if (verifyRun) {
    verifyResults = commands.map((entry) => {
      const guardrail = asGuardrail(entry.argv);
      const result = guardrail ? (({ findings, name, ...rest }) => ({ ...rest, guardrail: name }))(runGuardrail(root, guardrail, timeoutSeconds)) : runVerifyCommand(root, entry, timeoutSeconds);
      return { ...result, line: entry.line, command: entry.argv, passed: guardrailPassed(result), proof: proofs.get(entry.line) };
    });
    output = verifyResults.map((result) => `$ ${result.line} (${result.status}, ${result.summary})\n${result.output}`).join('\n');
    const failing = verifyResults.find((result) => !result.passed);
    observed = { status: failing ? failing.exitCode : 0 };
  } else if (phaseGuardrailEntry) {
    const { findings, ...result } = runGuardrail(root, phaseGuardrailEntry, timeoutSeconds);
    phaseGuardrail = result;
    output = result.output;
    observed = { status: guardrailPassed(result) ? 0 : result.exitCode ?? 1, ...(result.status === 'timeout' ? { error: { code: 'ETIMEDOUT' } } : {}), guardrailName: result.name };
  } else {
    observed = spawnSync(argv[0], argv.slice(1), { cwd: root, encoding: 'utf8', timeout: timeoutSeconds * 1000, maxBuffer: 8 * 1024 * 1024 });
    output = `${observed.stdout ?? ''}${observed.stderr ?? ''}`.replace(/\b(?:sk-proj-|(?:sk|rk)_live_|gh[pousr]_)[A-Za-z0-9_-]+\b/g, '[REDACTED]');
  }
  // The project's own guardrails run whatever command the phase chose; one equal to a command runs once, as it.
  const ran = new Set((verifyRun ? commands.map((entry) => entry.argv) : [argv]).map(commandKey));
  const guardrails = guardrailList.filter((entry) => !ran.has(commandKey(entry.command)));
  const guarded = [...(phaseGuardrail ? [phaseGuardrail] : []), ...guardrails.map((entry) => runGuardrail(root, entry, timeoutSeconds)).map(({ findings, ...result }) => result)].map((result) => {
    // The argv is pinned by the base commit, but a package script is read from the candidate: show when the phase changed it.
    const script = packageScriptChange(root, base, result.command);
    return script ? { ...result, scriptChanged: script, summary: `${result.summary}; its package script changed in this phase (${clip(script.before ?? '(none)', 120)} -> ${clip(script.after ?? '(none)', 120)})` } : result;
  });
  const blocking = guarded.filter((result) => !guardrailPassed(result));
  let unchanged = candidateTree(root) === candidate;
  try { run('git', ['diff', '--exit-code'], { cwd: root }); } catch { unchanged = false; }
  const status = observed.status === 0 && !observed.error && unchanged && !blocking.length && verifyResults.every((result) => result.passed) ? 'pass' : 'fail';
  const timedOut = observed.error?.code === 'ETIMEDOUT';
  const failingLines = verifyResults.filter((result) => !result.passed);
  const commandSummary = !unchanged ? 'Validation changed the candidate; stage and validate the corrected tree.'
    : verifyRun ? (failingLines.length ? failingLines.map((result) => `verify ${result.line} ${result.status}: ${result.summary}`).join('; ') : `${verifyResults.length} verify command(s) passed`)
    : timedOut ? `Command exceeded ${timeoutSeconds} s and was stopped; raise --timeout-seconds or validation.runTimeoutSeconds in ${STATE_DIR}/config.json` : observed.guardrailName ? `Command ran as guardrail ${observed.guardrailName}` : observed.error?.message ?? `Command exited ${observed.status ?? observed.signal}`;
  const summary = blocking.length ? `${commandSummary}; guardrail ${blocking.map((result) => `${result.name} ${result.status}: ${result.summary}`).join('; guardrail ')}` : commandSummary;
  const validation = { phase: phase.id, status, command: verifyRun ? commands.map((entry) => entry.line) : argv, summary, candidate, executed: true, output, at: now(), allowedPaths: paths, changedPaths: changed, exitCode: observed.status };
  if (verifyRun) {
    validation.verify = contract.map((entry) => (entry.argv ? (({ output: _output, passed, ...result }) => result)(verifyResults.find((result) => result.line === entry.line)) : { line: entry.line, status: 'agent', summary: `handed to the agent: ${entry.reason}` }));
    const green = commands.filter((entry) => proofs.get(entry.line) === 'already-green').map((entry) => entry.line);
    if (green.length) validation.alreadyGreen = { reason: String(options.already_green), lines: green };
  }
  if (guarded.length) validation.guardrails = guarded;
  if (lessons.length) validation.lessons = lessons;
  if (visual) validation.verificationManifest = { path: String(options.verification), hash: visual.hash };
  if (phase.verificationRequired && (!visual || visual.manifest.steps.some((step) => step.status !== 'pass'))) validation.status = 'fail';
  // Each verify command is its own step of the report, beside the guardrails and any attached manifest.
  const verifySteps = verifyResults.map((result) => ({ name: `Verify ${result.line}`, status: result.passed ? 'pass' : 'fail', expected: `exits 0 (${result.proof === 'seen-red' ? 'seen failing before the work' : result.proof === 'guardrail' ? 'a recorded project guardrail' : `already green: ${options.already_green}`})`, observed: `${result.status}: ${result.summary}`, output: result.output }));
  const evidence = visual && verifySteps.length ? { ...visual, manifest: { ...visual.manifest, steps: [...verifySteps, ...visual.manifest.steps] } } : visual;
  validation.verification = writeReport(root, { title: phase.title, phase: phase.id, candidate, validation, evidence, steps: [...verifySteps, ...(phase.verificationRequired && !visual ? [{ name: 'Required verification', status: 'unverified', observed: 'No verification manifest was supplied.' }] : [])] });
  validation.evidence = storeEvidence(root, 'validation', Buffer.from(JSON.stringify(validation)));
  phase.allowedPaths = paths;
  phase.validation = validation;
  if (discoveryEnrolled(root, state)) phase.retryCandidate = null;
  state.lastValidation = validation;
  saveState(root, state);
  event(root, 'validation', { phase: phase.id, status: validation.status, candidate, report: validation.verification.path });
  return validation;
}

function expectRed(root, state, phase, options) {
  if (options.run !== undefined || options.command !== undefined || options.rerun !== undefined) throw new Error('--expect-red runs the verify lines on their own; leave out --run, --command and --rerun');
  const { lines, results, record } = recordExpectRed(root, state, phase, validationTimeoutSeconds(root, options));
  const out = results.map((result) => (result.status === 'fail' ? `Seen failing: ${result.line} (${result.summary})` : result.status === 'pass' ? `Passes before the work: ${result.line}; at validation it needs to be a recorded guardrail or --already-green REASON` : `Not seen failing: ${result.line} (${result.status}: ${result.summary})`));
  for (const entry of lines.filter((item) => !item.argv)) out.push(`Not a command, for the agent: ${entry.line} (${entry.reason})`);
  process.stdout.write(`Red run recorded for ${phase.id}: ${record.red.length} of ${results.length} command line(s) seen failing.\n${out.map((line) => `- ${line}\n`).join('')}`);
}

const gitOut = (root, args) => {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return result.status === 0 ? result.stdout.trim() : null;
};

// `riff wave validate PHASE --status [--wait]`: the last detached validation of the phase. Running: says so, or
// waits with --wait. Ended: prints its own output and exit code, as the validation command would have.
function validationStatus(root, id, options) {
  let job = latestJob(root, (entry) => entry.kind === 'validation' && entry.phases.includes(id));
  if (job?.status === 'running' && options.wait === true) job = awaitJob(root, job);
  if (!job) { process.stdout.write(`No detached validation of ${id}.\n`); return; }
  if (job.status === 'running') { process.stdout.write(`Validation of ${id} is running detached since ${job.started_at} (process ${job.pid ?? 'starting'}).\n`); return; }
  relayJob(job, `riff ${job.args.join(' ')}`);
}

export function main({ root, options, id }) {
  if (options.status === true) { validationStatus(root, id, options); return; }
  const runs = (options.run === true || options.rerun === true) && options.expect_red === undefined;
  if (runs && !beginJob()) {
    // The command's own arguments, run again in the detached job; the same run on the same trees is joined.
    const args = process.argv.slice(2);
    const candidate = gitOut(root, ['write-tree']);
    const head = gitOut(root, ['rev-parse', '--verify', '-q', 'HEAD']);
    relayJob(awaitJob(root, detachedJob(root, { kind: 'validation', key: sha(JSON.stringify(['validation', args, candidate, head])), phases: [id], candidate, head, args })), `riff ${args.join(' ')}`);
    return;
  }
  withLock(root, () => validateLocked(root, readState(root), options, id));
}

function validateLocked(root, state, options, id) {
  const phase = phaseById(state, id);
  activePhase(state, phase);
  if (options.expect_red !== undefined) { expectRed(root, state, phase, options); return; }
  const validation = validateCandidate(root, state, phase, options);
  const verifyLines = (validation.verify ?? []).map((result) => (result.status === 'agent' ? `Verify, for the agent: ${result.line}\n` : `Verify ${result.line}: ${result.status} (${result.summary})\n`)).join('');
  process.stdout.write(`Validation ${validation.status} recorded for ${id}.\n${validation.status === 'fail' && validation.summary ? `${validation.summary}\n` : ''}${verifyLines}${(validation.guardrails ?? []).map((result) => `Guardrail ${describeResult(result)}\n`).join('')}${validation.verification ? `Report: ${path.join(root, validation.verification.path)}\n` : 'Declaration only; use --run for completion evidence.\n'}`);
  if (validation.status === 'fail') process.exitCode = 1;
}
