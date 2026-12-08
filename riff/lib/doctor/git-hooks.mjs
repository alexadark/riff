import { existsSync, lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { GIT_HOOK_MARKER, GIT_HOOK_NAMES, gitHooksDir, isRiffGitHook } from '../install/git-hooks.mjs';

export const order = 120;

export function check(context) {
  const { root, add } = context;
  for (const name of GIT_HOOK_NAMES) {
    try {
      const target = path.join(gitHooksDir(root), name);
      const text = existsSync(target) && !lstatSync(target).isSymbolicLink() ? readFileSync(target, 'utf8') : '';
      const valid = isRiffGitHook(text);
      if (valid && !text.includes('--git-common-dir')) add('warn', `Git ${name}`, 'wrapper predates linked-worktree support; run riff resync');
      else if (valid && !text.includes(GIT_HOOK_MARKER)) add('warn', `Git ${name}`, 'installed and chained under the old name; run riff relink when no phase is active');
      // post-checkout only carries host settings into new linked worktrees: older installs lack it.
      else if (!valid && name === 'post-checkout') add('warn', `Git ${name}`, 'missing RIFF wrapper: new linked worktrees get no host settings; run riff resync');
      else add(valid ? 'ok' : 'error', `Git ${name}`, valid ? 'installed and chained' : 'missing RIFF wrapper');
    } catch (error) { add('error', `Git ${name}`, error.message); }
  }
}
