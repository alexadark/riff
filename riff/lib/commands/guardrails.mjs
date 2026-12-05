import { readFileSync } from 'node:fs';
import { fail, now, parseOptions } from '../core/cli.mjs';
import { validationTimeoutSeconds } from '../core/config.mjs';
import { gitRoot } from '../core/git.mjs';
import { writeJson } from '../core/paths.mjs';
import { describeResult, detectGuardrails, GUARDRAILS_FILE, guardrailPassed, parseGuardrails, readGuardrails, recordGuardrails, runGuardrail } from '../guardrails.mjs';
import { localPath } from '../safety.mjs';

export const usage = { lifecycle: [
    "riff guardrails detect [--json]",
    "riff guardrails record [--file FILE] [--timeout-seconds N]   (the user's list wins over detection)",
    "riff guardrails run   (CI: every recorded guardrail, baseline findings tolerated)",
  ] };

function cmdGuardrails(tokens) {
  const root = gitRoot();
  const action = tokens[0] ?? 'list';
  const options = parseOptions(tokens.slice(1));
  const timeoutSeconds = validationTimeoutSeconds(root, options);
  if (action === 'list') {
    process.stdout.write(`${JSON.stringify(readGuardrails(root) ?? [], null, 2)}\n`);
  } else if (action === 'detect') {
    const detected = detectGuardrails(root);
    if (options.json) process.stdout.write(`${JSON.stringify(detected, null, 2)}\n`);
    else process.stdout.write(detected.length ? detected.map((entry) => `${entry.name}: ${entry.command.join(' ')} (from ${entry.source})\n`).join('') : 'No lint, type or test command found in package scripts, Makefile or CI.\n');
  } else if (action === 'record') {
    let list;
    let origin;
    if (options.file) {
      list = parseGuardrails(readFileSync(localPath(root, options.file), 'utf8'), options.file).map(({ baseline, ...entry }) => ({ ...entry, source: 'user' }));
      origin = `the list in ${options.file}`;
    } else {
      const existing = readGuardrails(root);
      if (existing?.some((entry) => entry.source === 'user')) {
        list = existing;
        origin = `the user's list already in ${GUARDRAILS_FILE}; detection skipped`;
      } else {
        // Detection refreshes what it found before; an entry added by hand stays.
        const detected = detectGuardrails(root);
        const kept = (existing ?? []).filter((entry) => !detected.some((found) => found.name === entry.name && found.source === entry.source));
        const refreshed = (existing ?? []).map((entry) => (kept.includes(entry) ? entry : detected.find((found) => found.name === entry.name)));
        list = [...refreshed, ...detected.filter((found) => !refreshed.some((entry) => entry.name === found.name))];
        origin = kept.length ? `the commands found in the project, beside the ${kept.length} entr${kept.length === 1 ? 'y' : 'ies'} added by hand` : 'the commands found in the project';
      }
    }
    if (!list.length) { process.stdout.write(`No lint, type or test command found; nothing recorded. Give your own with riff guardrails record --file FILE.\n`); return; }
    if (options.timeout_seconds !== undefined) list = list.map((entry) => ({ ...entry, timeoutSeconds: entry.timeoutSeconds ?? timeoutSeconds }));
    process.stdout.write(`Recording from ${origin}; each runs once now.\n`);
    const { kept, notes } = recordGuardrails(root, list, timeoutSeconds, now());
    notes.forEach((note) => process.stdout.write(`- ${note}\n`));
    if (!kept.length) { process.stdout.write('Nothing recorded.\n'); process.exitCode = 1; return; }
    writeJson(localPath(root, GUARDRAILS_FILE), { version: 1, guardrails: kept });
    process.stdout.write(`Wrote ${GUARDRAILS_FILE}; commit it so every validation and CI run it.\n`);
  } else if (action === 'run') {
    const list = readGuardrails(root);
    if (!list?.length) { process.stdout.write(`No guardrails recorded in ${GUARDRAILS_FILE}.\n`); return; }
    const results = list.map((entry) => runGuardrail(root, entry, timeoutSeconds));
    results.forEach((result) => process.stdout.write(`${describeResult(result)}\n`));
    const failed = results.filter((result) => !guardrailPassed(result));
    if (failed.length) {
      failed.forEach((result) => process.stderr.write(`${result.output}\n`));
      throw new Error(`${failed.length} guardrail(s) failed: ${failed.map((result) => result.name).join(', ')}`);
    }
  } else throw new Error('use guardrails list, guardrails detect [--json], guardrails record [--file FILE] [--timeout-seconds N], or guardrails run [--timeout-seconds N]');
}

export function main(tokens) {
  try { cmdGuardrails(tokens); } catch (error) { fail(error.message); }
}
