import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { fail, now, optionRequired, parseOptions } from '../core/cli.mjs';
import { event } from '../core/events.mjs';
import { gitRoot } from '../core/git.mjs';
import { withLock } from '../core/lock.mjs';
import { readJson } from '../core/paths.mjs';
import { localPath, phaseId } from '../safety.mjs';

export const usage = { lifecycle: [
    "riff incident log --evidence FILE",
  ] };

function cmdIncident(tokens) {
  if (tokens[0] !== 'log') throw new Error('use incident log --evidence FILE');
  const options = parseOptions(tokens.slice(1));
  const root = gitRoot();
  const entry = readJson(localPath(root, optionRequired(options, 'evidence')));
  for (const field of ['id', 'title', 'impact', 'rootCause', 'prevention']) if (typeof entry[field] !== 'string' || !entry[field].trim()) throw new Error(`incident requires ${field}`);
  phaseId(entry.id);
  if (!['critical', 'high', 'medium', 'low'].includes(entry.severity)) throw new Error('incident requires a valid severity');
  const file = localPath(root, 'INCIDENTS.md');
  const previous = existsSync(file) ? readFileSync(file, 'utf8') : '# Production incidents\n';
  const marker = `<!-- incident:${entry.id} -->`;
  if (previous.includes(marker)) { process.stdout.write(`Incident ${entry.id} already recorded.\n`); return; }
  const line = (text) => String(text).replace(/[\r\n]+/g, ' ');
  appendFileSync(file, `${existsSync(file) ? '' : previous}\n${marker}\n## ${now().slice(0, 10)}: ${line(entry.title)}\n\n- **Severity:** ${entry.severity}\n- **Phase:** ${line(entry.phase ?? 'not specified')}\n- **Impact:** ${line(entry.impact)}\n- **Root cause:** ${line(entry.rootCause)}\n- **Prevention:** ${line(entry.prevention)}\n`);
  event(root, 'incident_recorded', { id: entry.id, severity: entry.severity });
  process.stdout.write(`Incident ${entry.id} appended to INCIDENTS.md.\n`);
}

export function main(tokens) {
  try { withLock(gitRoot(), () => cmdIncident(tokens)); } catch (error) { fail(error.message); }
}
