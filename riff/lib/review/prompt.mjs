import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../core/cli.mjs';

const PROMPTS = fileURLToPath(new URL('../../references/review-prompts/', import.meta.url));
export const REVIEW_TYPES = ['discovery', 'functional', 'security', 'delivery'];

export function buildPrompt(type, context) {
  if (!REVIEW_TYPES.includes(type)) throw new Error(`unknown review type ${type}`);
  return [readFileSync(path.join(PROMPTS, 'shared.md'), 'utf8'), readFileSync(path.join(PROMPTS, `${type}.md`), 'utf8'), '## Context', context].join('\n\n');
}

export const REVIEW_DIFF_LIMIT = 60000;

export function reviewDiff(root, args, pathspec = []) {
  const limit = pathspec.length ? ['--', ...pathspec] : [];
  const stat = run('git', [...args, '--stat', ...limit], { cwd: root });
  const patch = run('git', [...args, ...limit], { cwd: root, maxBuffer: 256 * 1024 * 1024 });
  const truncated = patch.length > REVIEW_DIFF_LIMIT;
  return `Changed files:\n${stat || '(none)'}\n\nDiff${truncated ? ` (truncated to ${REVIEW_DIFF_LIMIT} characters; read the files for the rest)` : ''}:\n\`\`\`diff\n${patch.slice(0, REVIEW_DIFF_LIMIT)}\n\`\`\``;
}

export function reviewPhaseContext(phase) {
  const list = (items) => items?.length ? items.map((item) => `- ${item}`).join('\n') : '- (none stated; infer from the outcome and flag the gap)';
  return [`Phase ${phase.id}: ${phase.title}`, `Outcome: ${phase.outcome || '(none stated)'}`, phase.demo ? `Demo: ${phase.demo}` : null,
    `done_when:\n${list(phase.done_when)}`, `verify:\n${list(phase.verify)}`, phase.risks?.length ? `Risks:\n${list(phase.risks)}` : null].filter(Boolean).join('\n');
}
