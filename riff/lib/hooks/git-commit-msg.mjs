import { existsSync, readFileSync } from 'node:fs';
import { event } from '../core/events.mjs';
import { pathsFor } from '../core/paths.mjs';

// Git calls this hook with the message file and no JSON payload.
export const raw = true;

export function main(root, tokens) {
  const name = tokens[0];
  const messageFile = tokens.find((token) => !token.startsWith('--') && token !== name);
  const summary = messageFile && existsSync(messageFile) ? readFileSync(messageFile, 'utf8').split('\n')[0].slice(0, 160) : null;
  if (existsSync(pathsFor(root).riff)) event(root, 'git_commit_msg', { summary });
}
