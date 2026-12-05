import { listModules, riffVersion } from '../core/cli.mjs';

const COMMANDS = new URL('./', import.meta.url);
const WAVE = new URL('../wave/', import.meta.url);

// The help text is assembled from the usage lines each command and wave subcommand file exports: a list
// goes to the "usage" section, an object names its sections. Within a section the entries below keep this
// order; an entry not listed here (a newly added file) follows them, sorted by name.
const ORDER = {
  advice: ['model-advice'],
  usage: ['init', 'resync', 'doctor', 'dashboard', 'status', 'next', 'delivery', 'discovery', 'review', 'wave select', 'observations', 'wave'],
  wave: ['wave sync', 'wave context', 'wave checkpoint', 'wave activate', 'wave validate', 'wave park', 'wave review', 'wave decision', 'wave risk', 'wave complete'],
  lifecycle: ['report', 'promote', 'incident', 'guardrails', 'lesson', 'improve', 'finish', 'state'],
};
const FOOTER = 'Loop stop kinds: credentials-or-access, third-party-verification, destructive-target, validation-failure.\nriff next names the one next action of a run; the command it names does the writing.\n';

async function usageEntries() {
  const entries = new Map();
  for (const name of listModules(COMMANDS)) if (name !== 'help') entries.set(name, (await import(new URL(`${name}.mjs`, COMMANDS))).usage);
  for (const name of listModules(WAVE)) entries.set(`wave ${name}`, (await import(new URL(`${name}.mjs`, WAVE))).usage);
  return entries;
}

function sectionLines(entries, section) {
  const lines = (usage) => (Array.isArray(usage) ? (section === 'usage' ? usage : []) : usage?.[section] ?? []);
  const known = ORDER[section].filter((key) => entries.has(key));
  const added = [...entries.keys()].filter((key) => !ORDER[section].includes(key)).sort();
  return [...known, ...added].flatMap((key) => lines(entries.get(key))).map((line) => `  ${line}\n`).join('');
}

export async function helpText() {
  const entries = await usageEntries();
  const advice = sectionLines(entries, 'advice');
  // Keep the lifecycle gates discoverable from the CLI without adding a second workflow.
  return `${advice ? `Model advice (never switches the active model):\n${advice}\n` : ''}RIFF ${riffVersion()}\n\nUsage:\n${sectionLines(entries, 'usage')}\nWave state examples:\n${sectionLines(entries, 'wave')}\nEvidence and lifecycle:\n${sectionLines(entries, 'lifecycle')}\n${FOOTER}`;
}

export async function main() {
  process.stdout.write(await helpText());
}
