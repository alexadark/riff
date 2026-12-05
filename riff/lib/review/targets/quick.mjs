import { baseline } from '../../core/git.mjs';
import { reviewDiff } from '../prompt.mjs';

// A quick change outside any phase: advisory only.
export function quickTarget(root, candidate) {
  return { candidate, advisory: true, context: `Quick change outside any phase. Staged candidate against HEAD.\n\n${reviewDiff(root, ['diff', '--cached', baseline(root)])}` };
}
