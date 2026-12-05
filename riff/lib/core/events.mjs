import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { localPath } from '../safety.mjs';
import { now } from './cli.mjs';
import { ensureDir, pathsFor } from './paths.mjs';

// Set by the host hook entry point: a checkout without a state folder records no events.
let statelessEventsSkipped = false;

export function skipEventsWithoutState() {
  statelessEventsSkipped = true;
}

export function event(root, type, data = {}) {
  const files = pathsFor(root);
  if (statelessEventsSkipped && !existsSync(files.riff)) return;
  localPath(root, files.events);
  ensureDir(files.events, true);
  appendFileSync(files.events, `${JSON.stringify({ at: now(), type, ...data })}\n`);
}

export function recentEvents(root, limit = 20) {
  const file = pathsFor(root).events;
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-limit).map((line) => {
    try { return JSON.parse(line); } catch { return { type: 'malformed_event', raw: line }; }
  }).reverse();
}
