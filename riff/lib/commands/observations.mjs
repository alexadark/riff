import { fail, parseOptions } from '../core/cli.mjs';
import { event } from '../core/events.mjs';
import { gitRoot } from '../core/git.mjs';
import { withLock } from '../core/lock.mjs';
import { readState, saveState } from '../core/state.mjs';
import { observationList, reviewObservation } from '../dashboard.mjs';

export const usage = [
  "riff observations list",
  "riff observations review --id ID --revision REV --status resolved --note \"Verified correction\"",
];

export function main(tokens) {
  try {
    const root = gitRoot();
    if (tokens[0] === 'review') withLock(root, () => {
      const state = readState(root);
      const options = parseOptions(tokens.slice(1));
      const review = reviewObservation(state, options);
      saveState(root, state);
      event(root, 'observation_reviewed', review);
      process.stdout.write(JSON.stringify(review) + '\n');
    });
    else if (!tokens.length || tokens[0] === 'list') process.stdout.write(JSON.stringify(observationList(readState(root))) + '\n');
    else throw new Error('Use observations list or observations review --id ID --revision REV --status pending|resolved|false_positive|expert_review --note REASON');
  } catch (error) { fail(error.message); }
}
