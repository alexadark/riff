import { readFacts } from './facts.mjs';
import { decide, ROWS } from './table.mjs';

// The pilot: the facts of a project in, one action out (docs/specs/data-contracts.md, D-007). It writes nothing; the
// command an action names does the writing, under its own gate. `riff next` prints `nextAction`; hooks call it in
// process. See riff/references/pilot.md for what the agent does with each action.

export { decide, readFacts, ROWS };

// The next action of the project at `root`, as `riff next --json` prints it: the decision without the row that
// produced it. `who` says who asks (readFacts): the calling command's environment by default.
export function nextAction(root, who = {}) {
  const { row: _row, ...action } = decide(readFacts(root, who));
  return action;
}
