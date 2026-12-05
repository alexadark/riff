import { run } from '../../core/cli.mjs';
import { checkTerminalPhaseEvidence } from '../../gates.mjs';
import { reviewPhaseContext } from '../prompt.mjs';

// The whole version at HEAD, once every phase is finished.
export function deliveryTarget(root, state, candidate) {
  checkTerminalPhaseEvidence(root, state);
  if (candidate !== run('git', ['rev-parse', 'HEAD^{tree}'], { cwd: root })) throw new Error('final delivery review must bind the committed HEAD candidate');
  if (run('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: root })) throw new Error('final delivery review requires a clean tracked candidate');
  if (state.deliveryReview?.status === 'fail' && state.deliveryReview.candidate === candidate) throw new Error('the last delivery review failed on this unchanged candidate; correct it first');
  const base = state.phases.map((phase) => phase.baseCommit).find(Boolean);
  const phases = state.phases.map((phase) => `## ${phase.status}${phase.acceptance ? ` (accepted by the owner with residual risks, review rounds stopped at the limit: ${phase.acceptance.reason})` : ''}\n${reviewPhaseContext(phase)}`).join('\n\n');
  return { candidate, context: `Roadmap phases:\n\n${phases}${base ? `\n\nWhole version since ${base}:\n${run('git', ['diff', base, 'HEAD', '--stat'], { cwd: root }) || '(no change)'}` : ''}` };
}
