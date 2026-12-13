import * as agy from './agy.mjs';
import * as claude from './claude.mjs';
import * as codex from './codex.mjs';
import * as command from './command.mjs';
import * as opencode from './opencode.mjs';

// One runner per `via` of a reviewer profile. Bridge runners drive a known reviewer CLI; `command` runs a
// program the project declares.
const RUNNERS = { agy, claude, codex, command, opencode };

export function runnerFor(via) {
  return Object.hasOwn(RUNNERS, via) ? RUNNERS[via] : null;
}

// The CLI binary of a bridge via; any other via resolves to the default bridge binary, as it always did.
export function bridgeBinary(via, env) {
  return (runnerFor(via)?.binary ?? claude.binary)(env);
}

export { canonicalFamily } from './families.mjs';
