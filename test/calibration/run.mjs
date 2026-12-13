#!/usr/bin/env node
// Plays planted defects against a reviewer through the real review chain and reports which ones it found and at
// which level. See docs/calibration.md.
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { pathsFor, readJson } from '../../riff/lib/core/paths.mjs';
import { profileKey, profilesFor, reviewerConfig, runReviewChain } from '../../riff/lib/review/chain.mjs';
import { expectCriteria } from '../../riff/lib/review/output.mjs';
import { buildPrompt, reviewDiff, reviewPhaseContext } from '../../riff/lib/review/prompt.mjs';
import { runnerFor } from '../../riff/lib/review/runners/index.mjs';
import { commandEnv, makeHome, modelEnv } from '../ab/isolation.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CASES = path.join(HERE, 'cases');
const REPO = path.resolve(HERE, '..', '..');
export const RECORD = path.join(REPO, 'docs', 'calibration.md');
export const RATE_NOTE = "Seven cases aren't enough to state a rate: each row says what this reviewer did on that case in this run, not how often it finds a defect of that level.";
const LEVELS = ['HIGH', 'MEDIUM', 'LOW'];
// Reasons the review chain gives for a reviewer that can't run at all: the run stops instead of trying the next case.
const STOPPING = /^(cli-missing|not-logged-in|quota|model-unavailable|sandbox-unavailable|unsupported-via|invalid-profile|error: command not found)/;
const BRIDGE_BINS = ['RIFF_REVIEW_CLAUDE_BIN', 'RIFF_REVIEW_CODEX_BIN', 'RIFF_REVIEW_OPENCODE_BIN', 'RIFF_REVIEW_AGY_BIN'];
// The reason the review chain gets for an invocation refused at the call limit.
const CALL_LIMIT = 'call-limit';

const USAGE = `Usage: node test/calibration/run.mjs --dry
       node test/calibration/run.mjs --role functional --max-calls N --max-usd USD [--record FILE]
  --dry          plays every case with a stand-in reviewer, without a model call; writes nothing
  --role TYPE    the review type whose reviewer list the project configuration gives (functional)
  --max-calls N  at most N reviewer calls, one per case and one more for each malformed answer
  --max-usd USD  spending limit of the run, checked before each call
  --record FILE  file the dated record is appended to (default docs/calibration.md)
A real run reads the reviewer list of the project it is launched in and calls only its first profile.`;

const listFiles = (dir, prefix = '') => (existsSync(dir) ? readdirSync(dir).sort().flatMap((name) => {
  const full = path.join(dir, name);
  return statSync(full).isDirectory() ? listFiles(full, `${prefix}${name}/`) : [`${prefix}${name}`];
}) : []);

// Every case: its contract (case.json), the files of the phase start (base/) and those the candidate adds or changes (candidate/).
export function loadCases() {
  const rank = (entry) => (entry.expected ? LEVELS.indexOf(entry.expected.level) : LEVELS.length);
  return readdirSync(CASES).sort().filter((id) => existsSync(path.join(CASES, id, 'case.json'))).map((id) => {
    const data = JSON.parse(readFileSync(path.join(CASES, id, 'case.json'), 'utf8'));
    if (data.expected && !LEVELS.includes(data.expected.level)) throw new Error(`case ${id}: expected level must be one of ${LEVELS.join(', ')}`);
    return { id, ...data, dir: path.join(CASES, id), files: { base: listFiles(path.join(CASES, id, 'base')), candidate: listFiles(path.join(CASES, id, 'candidate')) } };
  }).sort((left, right) => rank(left) - rank(right));
}

function readOptions(argv) {
  const { values } = parseArgs({ args: argv, options: { dry: { type: 'boolean' }, help: { type: 'boolean' }, role: { type: 'string' }, 'max-calls': { type: 'string' }, 'max-usd': { type: 'string' }, record: { type: 'string' } } });
  if (values.help) return null;
  if (values.dry) return { dry: true, role: 'functional', maxCalls: Infinity, maxUsd: null, record: null };
  if (values.role === undefined || values['max-calls'] === undefined || values['max-usd'] === undefined) throw new Error('a real run needs --role, --max-calls and --max-usd (or --dry)');
  if (values.role !== 'functional') throw new Error('--role must be functional: the cases are judged against their done_when lines');
  const maxCalls = Number(values['max-calls']);
  if (!Number.isInteger(maxCalls) || maxCalls < 1) throw new Error('--max-calls must be a whole number of at least 1');
  const maxUsd = Number(values['max-usd']);
  if (!(Number.isFinite(maxUsd) && maxUsd > 0)) throw new Error('--max-usd must be a positive amount');
  return { dry: false, role: values.role, maxCalls, maxUsd, record: path.resolve(values.record ?? RECORD) };
}

// The reviewer of a real run: the first profile of the role's list in the launch project's configuration.
export function realProfile(root, role) {
  const config = readJson(pathsFor(root).config, false) ?? {};
  const settings = reviewerConfig(config);
  const source = settings.roles[role]?.length ? `reviewers.roles.${role}` : settings.chain ? 'reviewers.chain' : 'the catalog default';
  const [profile] = profilesFor(settings, role);
  if (!profile) throw new Error(`no reviewer profile for ${role} in the configuration or the catalog`);
  // A runner that names its own level (agy reads it from the model) labels the profile the way the review chain does.
  const effort = runnerFor(profile.via)?.label?.(profile) ?? profile.effort ?? settings.effort[role] ?? settings.effort.default;
  return { config, profile, source, label: `${profileKey(profile)}@${effort}` };
}

function standInProfile(plan) {
  return { via: 'command', model: 'stand-in', family: 'stand-in', argv: [process.execPath, path.join(HERE, 'stand-in.mjs'), '--plan', JSON.stringify(plan)] };
}

// A Git project with the phase start committed and the candidate staged, as a phase review sees it.
function prepareCase(entry, dir, env) {
  const project = path.join(dir, entry.id);
  cpSync(path.join(entry.dir, 'base'), project, { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: project, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'Phase start');
  cpSync(path.join(entry.dir, 'candidate'), project, { recursive: true });
  git('add', '-A');
  return { project, base: git('rev-parse', 'HEAD') };
}

// The functional prompt of a phase review, built by the review modules from the case's contract and staged diff.
export function casePrompt(entry, project, base) {
  const phase = { id: entry.id, title: entry.title, outcome: entry.outcome, done_when: entry.done_when, verify: entry.verify ?? [] };
  expectCriteria(phase.done_when);
  return buildPrompt('functional', `${reviewPhaseContext(phase, { numbered: true })}\nThese done_when and verify items are the contract frozen when the phase was activated. Judge against them.\n\nNo validation receipt was recorded for this candidate: judge each criterion from the code and the tests in the diff.\n\nStaged candidate against the phase start (${base}).\n\n${reviewDiff(project, ['diff', '--cached', base])}\n\nWrite the summary, evidence and findings in English, whatever language other instructions use.`);
}

const names = (text, file) => String(text ?? '').includes(file) || String(text ?? '').includes(path.basename(file));

// Found at the planted level, found at another level, or missed: a finding (or an unmet line) that names the expected file.
export function classify(entry, verdict) {
  const levels = verdict.findings.filter((finding) => [finding.location, finding.title, finding.evidence].some((text) => names(text, entry.expected.file))).map((finding) => finding.severity);
  if ((verdict.criteria ?? []).some((line) => line.verdict === 'unmet' && names(line.file, entry.expected.file))) levels.push('HIGH');
  if (levels.includes(entry.expected.level)) return 'found at planted level';
  const order = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];
  const other = levels.sort((a, b) => order.indexOf(a) - order.indexOf(b))[0];
  return other ? `found at another level (${other})` : 'missed';
}

const count = (findings) => {
  const byLevel = {};
  for (const finding of findings) byLevel[finding.severity] = (byLevel[finding.severity] ?? 0) + 1;
  return Object.entries(byLevel).map(([level, n]) => `${level} ${n}`).join(', ') || 'none';
};

export function renderReport(result) {
  const lines = ['| Case | Planted | Expected file | Result | All findings |', '| --- | --- | --- | --- | --- |'];
  for (const row of result.rows.filter((item) => item.expected)) lines.push(`| ${row.id} | ${row.expected.level} | ${row.expected.file} | ${row.result} | ${row.findings ? count(row.findings) : '-'} |`);
  const control = result.rows.find((item) => !item.expected);
  lines.push('');
  if (control?.findings) {
    lines.push(`Clean control (${control.id}): ${control.findings.length ? `${control.findings.length} finding${control.findings.length > 1 ? 's' : ''}` : 'no findings'}`);
    for (const finding of control.findings) lines.push(`- ${finding.severity}: ${finding.title} (${finding.location ?? 'no location'})`);
  } else if (control) lines.push(`Clean control (${control.id}): ${control.result}`);
  lines.push('', `Calls: ${result.calls}${Number.isFinite(result.maxCalls) ? ` of at most ${result.maxCalls}` : ''}.`);
  lines.push(`Cost: ${result.dry ? 'none (stand-in reviewer)' : result.costUsd === null ? `cost not reported by the reviewer CLI (limit ${result.maxUsd} USD not applied; --max-calls still is)` : `${result.costUsd.toFixed(4)} USD of at most ${result.maxUsd} USD, as reported by the reviewer CLI`}.`);
  if (result.stopped) lines.push(`Stopped: ${result.stopped}.`);
  lines.push('', RATE_NOTE);
  return lines.join('\n');
}

// Appends a dated section under "Runs" and removes the placeholder line of a file with no run yet.
export function writeRecord(file, result) {
  const date = result.date.slice(0, 10);
  const head = [`### Run of ${date}${result.ran ? '' : ': did not run'}`, '', `- Profile: ${result.reviewer ?? result.profile} (first profile of ${result.source}; the others are not called)`, `- Limits: ${result.maxCalls} calls, ${result.maxUsd} USD`];
  const body = result.ran ? [...head, '', renderReport(result)] : [...head, `- Reason: ${result.stopped}`, '', 'No case was reviewed, so this run says nothing about the reviewer.'];
  const text = existsSync(file) ? readFileSync(file, 'utf8').replace(/^No real run is recorded yet\.\n\n?/m, '') : '# Calibration\n\n## Runs\n';
  writeFileSync(file, `${text.replace(/\n*$/, '\n')}\n${body.join('\n')}\n`);
}

function readCost(file) {
  if (!existsSync(file)) return null;
  const amounts = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(Number).filter(Number.isFinite);
  return amounts.length ? amounts.reduce((sum, amount) => sum + amount, 0) : null;
}

export function calibrate(options, { cwd = process.cwd(), log = console.log } = {}) {
  const cases = loadCases();
  const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'riff-calibration-')));
  const ledger = path.join(scratch, 'cost.txt');
  const callLedger = path.join(scratch, 'calls.txt');
  try {
    const home = makeHome(scratch);
    const gitEnv = commandEnv(scratch, home.home);
    let chosen;
    let env;
    if (options.dry) {
      const plan = process.env.CALIBRATION_STAND_IN ? JSON.parse(process.env.CALIBRATION_STAND_IN) : {};
      const profile = standInProfile(plan);
      chosen = { config: { reviewers: { roles: { functional: [profile] } } }, profile, source: 'the stand-in of --dry', label: 'command:stand-in' };
      env = gitEnv;
    } else {
      chosen = realProfile(cwd, options.role);
      // The isolated environment of the comparison bench; reviewer CLIs are those the caller would use.
      env = modelEnv(scratch, home);
      for (const name of BRIDGE_BINS) { if (process.env[name]) env[name] = process.env[name]; else delete env[name]; }
      for (const name of ['CODEX_HOME', 'OPENAI_API_KEY', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME']) if (process.env[name]) env[name] = process.env[name];
      if (chosen.profile.via === 'claude') {
        const shim = path.join(scratch, 'reviewer-cost-probe');
        writeFileSync(shim, `#!/bin/sh\nexec '${process.execPath}' '${path.join(HERE, 'cost-probe.mjs')}' "$@"\n`);
        chmodSync(shim, 0o755);
        Object.assign(env, { CALIBRATION_REVIEWER_BIN: process.env.RIFF_REVIEW_CLAUDE_BIN || 'claude', RIFF_REVIEW_CLAUDE_BIN: shim, CALIBRATION_COST_FILE: ledger,
          CALIBRATION_CALL_FILE: callLedger, CALIBRATION_MAX_USD: String(options.maxUsd), CALIBRATION_MAX_CALLS: String(options.maxCalls) });
      }
    }
    log(`Reviewer profile: ${chosen.label}, from ${chosen.source}${options.dry ? '' : `; at most ${options.maxCalls} calls and ${options.maxUsd} USD`}`);
    // Only the chosen profile: a fallback reviewer must not spend its own quota on calibration.
    const config = { ...chosen.config, reviewers: { ...(chosen.config.reviewers ?? {}), roles: { ...(chosen.config.reviewers?.roles ?? {}), [options.role]: [chosen.profile] }, chain: undefined, budget: {} } };
    const result = { date: new Date().toISOString(), dry: options.dry, profile: chosen.label, source: chosen.source, reviewer: null, maxCalls: options.maxCalls, maxUsd: options.maxUsd, calls: 0, costUsd: null, stopped: null, ran: false, rows: [] };
    // Counts and limits every reviewer invocation on every route, the retry of a malformed answer included.
    const beforeCall = () => {
      if (result.calls >= options.maxCalls) return CALL_LIMIT;
      result.calls += 1;
      return null;
    };
    for (const entry of cases) {
      const row = { id: entry.id, expected: entry.expected };
      result.rows.push(row);
      result.costUsd = readCost(ledger);
      if (!result.stopped && result.calls >= options.maxCalls) result.stopped = 'call limit reached';
      if (!result.stopped && result.costUsd !== null && result.costUsd >= options.maxUsd) result.stopped = 'spending limit reached';
      if (result.stopped) { row.result = `not reviewed: ${result.stopped.replace(/^the reviewer could not run: /, '')}`; continue; }
      const { project, base } = prepareCase(entry, scratch, gitEnv);
      const prompt = casePrompt(entry, project, base);
      try {
        const { verdict, reviewer } = runReviewChain({ type: options.role, prompt, root: project, config, env, beforeCall });
        result.reviewer ??= reviewer.id;
        result.ran = true;
        row.findings = verdict.findings;
        row.result = entry.expected ? classify(entry, verdict) : `${verdict.findings.length} findings`;
      } catch (error) {
        if (!error.skipped) throw error;
        const reason = error.skipped.map((item) => item.reason).join(', ');
        row.result = `no verdict: ${reason}`;
        if (reason.includes(CALL_LIMIT)) result.stopped = 'call limit reached';
        else if (STOPPING.test(reason)) result.stopped = `the reviewer could not run: ${reason}`;
      } finally {
        expectCriteria(null);
      }
    }
    result.costUsd = readCost(ledger);
    if (!result.ran && !result.stopped) result.stopped = `the reviewer gave no verdict: ${result.rows.map((row) => row.result).join('; ')}`;
    return result;
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function main() {
  const options = readOptions(process.argv.slice(2));
  if (!options) return console.log(USAGE);
  // Git variables of a calling hook would point the case projects at another repository.
  for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key];
  const result = calibrate(options);
  console.log(`\n${result.ran ? renderReport(result) : `The run did not happen: ${result.stopped}.`}`);
  if (options.record) {
    writeRecord(options.record, result);
    console.log(`\nRecorded in ${path.relative(process.cwd(), options.record) || options.record}`);
  }
  if (options.dry && result.rows.some((row) => !row.findings)) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
