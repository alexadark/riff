import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { event } from './core/events.mjs';
import { PLUGIN_ROOT, stateDirFor } from './core/paths.mjs';
import { phaseById, saveState } from './core/state.mjs';
import { DISCOVERY_REQUIRED_FILES } from './delivery-contract.mjs';
import { localPath, phaseId } from './safety.mjs';

// Worker briefs and worker reports (docs/specs/data-contracts.md, D-007 and D-008). `riff brief make PHASE` writes
// the brief of a phase from riff/references/brief-template.md and the state; the same state gives the same bytes,
// so the brief holds no date, no absolute path and nothing read from the clock or the machine. A worker hands back a
// report of a fixed shape that `riff brief check FILE` validates; its missing facts are stored with the phase
// (`missingFacts`, added the first time a report names one) and listed in the final report.

const TEMPLATE = path.join(PLUGIN_ROOT, 'references', 'brief-template.md');

// The dossier is the planning skills' work: a worker never edits it.
const DOSSIER = [...DISCOVERY_REQUIRED_FILES, 'docs/specs/', 'docs/diagrams/'];

// RIFF commands that change the project state: the driver runs them, never a worker.
const DRIVER_COMMANDS = ['riff wave', 'riff review', 'riff finish', 'riff improve', 'riff brief check'];

const REPORT_FIELDS = ['phase', 'branch', 'commits', 'checks', 'missing_facts'];
const CHECK_FIELDS = ['command', 'exit'];

// The file `riff brief make` writes for a phase, relative to the project root.
export const briefPath = (stateDir, id) => `${stateDir}/briefs/${id}.md`;

const code = (text) => `\`${text}\``;
const bullets = (items, empty) => (items.length ? items.map((item) => `- ${item}`).join('\n') : empty);

function sections(state, phase, stateDir) {
  const others = state.phases.filter((item) => item.id !== phase.id && item.status === 'active');
  const exclusions = [
    ...DOSSIER.map((file) => `${code(file)} (the dossier)`),
    `${code(`${stateDir}/`)} (the RIFF state: only RIFF commands write it)`,
    ...others.flatMap((item) => (item.owns ?? []).map((file) => `${code(file)} (phase ${item.id})`)),
  ];
  const report = { phase: phase.id, branch: '<your branch>', commits: ['<commit hash>'], checks: [{ command: phase.verify?.[0] ?? '<command>', exit: 0 }], missing_facts: ['<a fact this brief or the dossier did not give and you had to assume>'] };
  return {
    id: phase.id,
    title: phase.title || phase.id,
    outcome: phase.outcome || 'No outcome is written for this phase: build what the done_when lines describe.',
    done_when: (phase.done_when ?? []).length ? phase.done_when.map((line, index) => `${index + 1}. ${line}`).join('\n') : 'No done_when line is frozen for this phase: report it as a missing fact before you build.',
    verify: bullets((phase.verify ?? []).map(code), 'No verify line: say in your report which check proves each done_when line.'),
    owns: bullets((phase.owns ?? []).map(code), 'No owned paths are declared: change only what the outcome needs and list every file you touched in your report.'),
    exclusions: bullets(exclusions, ''),
    commands: [
      '- Run each verify line that is a command before your change and see it fail, then after your change and see it pass. Keep the failing output line for your report.',
      '- Commit your work on your own branch, in the worktree the driver gave you. Never push, never merge.',
      `- Never run the commands that change the RIFF state: ${DRIVER_COMMANDS.map(code).join(', ')}. The driver runs them; name the ones your work needs in your report.`,
    ].join('\n'),
    evidence: [
      'Hand back one JSON object of exactly this shape. The driver saves it to a file and validates it with `riff brief check FILE`; a field missing or added is refused.',
      '',
      '```json',
      JSON.stringify(report, null, 2),
      '```',
      '',
      '- `checks`: every command you ran last, with its real exit code.',
      '- `missing_facts`: each fact you had to assume because neither this brief nor the dossier gave it, one sentence each; an empty list when there was none.',
    ].join('\n'),
  };
}

// The brief of phase `id` as text, from the template and the state.
function renderBrief(root, state, id) {
  const phase = phaseById(state, phaseId(id));
  const values = sections(state, phase, stateDirFor(root));
  const text = readFileSync(TEMPLATE, 'utf8').replace(/\{\{(\w+)\}\}/g, (match, key) => {
    if (!Object.hasOwn(values, key)) throw new Error(`brief template names an unknown field ${key}`);
    return values[key];
  });
  return text.replace(/\n{3,}/g, '\n\n');
}

// Writes the brief of phase `id` and returns its path relative to the root.
export function makeBrief(root, state, id) {
  const text = renderBrief(root, state, id);
  const relative = briefPath(stateDirFor(root), id);
  const file = localPath(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return relative;
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonEmpty = (value) => typeof value === 'string' && value.trim().length > 0;

// Validates a worker report against D-008 and the state; returns it or throws naming the field at fault.
export function validateReport(report, state) {
  const refuse = (problem) => { throw new Error(`worker report: ${problem}`); };
  if (!isObject(report)) refuse(`must be a JSON object with ${REPORT_FIELDS.join(', ')}`);
  for (const key of Object.keys(report)) if (!REPORT_FIELDS.includes(key)) refuse(`${key} isn't a field of a worker report (${REPORT_FIELDS.join(', ')})`);
  if (!nonEmpty(report.phase)) refuse('phase must be a phase id');
  if (!state.phases.some((phase) => phase.id === report.phase)) refuse(`unknown phase ${report.phase}`);
  if (!nonEmpty(report.branch)) refuse('branch must be a non-empty string');
  if (!Array.isArray(report.commits)) refuse('commits must be a list of commit hashes');
  report.commits.forEach((commit, index) => { if (typeof commit !== 'string' || !/^[0-9a-f]{7,64}$/.test(commit)) refuse(`commits[${index}] must be a commit hash`); });
  if (!Array.isArray(report.checks)) refuse('checks must be a list of { command, exit }');
  report.checks.forEach((check, index) => {
    if (!isObject(check)) refuse(`checks[${index}] must be an object with command and exit`);
    for (const key of Object.keys(check)) if (!CHECK_FIELDS.includes(key)) refuse(`checks[${index}].${key} isn't a field of a check (command, exit)`);
    if (!nonEmpty(check.command)) refuse(`checks[${index}].command must be a non-empty string`);
    if (!Number.isInteger(check.exit)) refuse(`checks[${index}].exit must be an integer`);
  });
  if (!Array.isArray(report.missing_facts) || !report.missing_facts.every(nonEmpty)) refuse('missing_facts must be a list of strings');
  return report;
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

// Records a validated report: its missing facts join the phase's list, once each, and a `worker_report` event
// keeps the rest. Call under the lock with a fresh state. Returns the summary line.
export function recordReport(root, state, report) {
  const phase = phaseById(state, report.phase);
  const facts = report.missing_facts.map((fact) => fact.trim());
  if (facts.length) {
    phase.missingFacts = [...new Set([...(phase.missingFacts ?? []), ...facts])];
    saveState(root, state);
  }
  const failed = report.checks.filter((check) => check.exit !== 0).length;
  event(root, 'worker_report', { phase: phase.id, branch: report.branch, commits: report.commits, checks: report.checks.length, failed_checks: failed, missing_facts: facts.length });
  const checks = `${plural(report.checks.length, 'check')}${report.checks.length ? (failed ? ` (${failed} failed)` : ' (all passed)') : ''}`;
  return `Worker report for ${phase.id} is valid: branch ${report.branch}, ${plural(report.commits.length, 'commit')}, ${checks}, ${plural(facts.length, 'missing fact')} recorded.`;
}

// The final report's lines: one per missing fact, in phase order.
export function missingFactLines(state) {
  const lines = state.phases.flatMap((phase) => (phase.missingFacts ?? []).map((fact) => `- ${phase.id}: ${fact}`));
  return lines.length ? lines : ['- none'];
}
