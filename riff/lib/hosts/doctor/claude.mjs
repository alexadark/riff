import { homedir } from 'node:os';
import path from 'node:path';
import { executable } from '../../core/cli.mjs';
import { mainCheckoutOf, otherWorktrees } from '../../core/git.mjs';
import { frameworkTarget, PLUGIN_ROOT, readJson } from '../../core/paths.mjs';
import { CLAUDE_COMPACT_WINDOW, CLAUDE_MARKETPLACE, CLAUDE_SETTINGS } from '../hooks/claude.mjs';
import { HOOK_ID, isManagedHook } from '../hooks/codex.mjs';
import { worktreeClaudeSettingsGap } from '../install/claude.mjs';
import { isReviewSnapshot } from '../../review/snapshot.mjs';

export function claudeWindow(root) {
  const fromEnv = process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW;
  if (fromEnv) return { value: Number(fromEnv), source: 'CLAUDE_CODE_AUTO_COMPACT_WINDOW' };
  for (const file of [path.join(root, CLAUDE_SETTINGS), path.join(root, '.claude', 'settings.json'), path.join(homedir(), '.claude', 'settings.json')]) {
    let value;
    try { value = readJson(file, false)?.autoCompactWindow; } catch { continue; }
    if (value !== undefined) return { value: Number(value), source: file };
  }
  return null;
}

export function claudeDoctor(root) {
  const results = [];
  try {
    const settings = readJson(path.join(root, CLAUDE_SETTINGS));
    const commands = Object.values(settings.hooks ?? {}).flat().flatMap((group) => group.hooks ?? []).map((hook) => String(hook.command ?? '')).filter(isManagedHook);
    if (commands.length < 6) throw new Error(`only ${commands.length}/6 RIFF hook groups found; run riff resync`);
    if (commands.some((command) => !command.includes(HOOK_ID))) results.push(['warn', 'Claude Code hooks', `${commands.length} managed groups in ${CLAUDE_SETTINGS} under the old hook identifier; run riff relink when no phase is active`]);
    else results.push(['ok', 'Claude Code hooks', `${commands.length} managed groups in ${CLAUDE_SETTINGS}`]);
  } catch (error) { results.push(['error', 'Claude Code hooks', error.message]); }
  const window = claudeWindow(root);
  if (!window || !Number.isFinite(window.value)) results.push(['warn', 'Claude Code compaction', `no autoCompactWindow: Claude Code compacts near 967K; run riff resync to set ${CLAUDE_COMPACT_WINDOW}`]);
  else if (window.value > CLAUDE_COMPACT_WINDOW) results.push(['warn', 'Claude Code compaction', `${window.value} from ${window.source} is above ${CLAUDE_COMPACT_WINDOW}`]);
  else results.push(['ok', 'Claude Code compaction', `${window.value} from ${window.source}`]);
  let known = {};
  try { known = readJson(path.join(homedir(), '.claude', 'plugins', 'known_marketplaces.json'), false) ?? {}; } catch { /* unreadable registry */ }
  const location = known[CLAUDE_MARKETPLACE]?.installLocation ?? known[CLAUDE_MARKETPLACE]?.source?.path;
  const framework = frameworkTarget(root) ?? PLUGIN_ROOT;
  if (location && path.resolve(location) === framework) results.push(['ok', 'Claude Code plugin', `marketplace ${CLAUDE_MARKETPLACE} -> ${framework}`]);
  else results.push(['warn', 'Claude Code plugin', `${location ? `marketplace ${CLAUDE_MARKETPLACE} points to ${location}` : `marketplace ${CLAUDE_MARKETPLACE} not registered`}; once per machine run: claude plugin marketplace add ${framework}`]);
  results.push(executable('claude') ? ['ok', 'executable claude', 'available'] : ['warn', 'executable claude', 'missing; Claude Code host unavailable on this machine']);
  return results;
}

// Linked worktrees missing the main checkout's plugin and RIFF hooks, which live in untracked settings.
export function worktreeSettingsGaps(root) {
  const notes = [];
  let main;
  let worktrees;
  try {
    main = mainCheckoutOf(root) ?? root;
    worktrees = [root, ...otherWorktrees(root)].filter((item) => path.resolve(item) !== path.resolve(main) && !isReviewSnapshot(item));
  } catch { return notes; }
  for (const worktree of worktrees) {
    try {
      const gap = worktreeClaudeSettingsGap(main, worktree);
      if (gap) notes.push(`linked worktree ${worktree}: ${gap}; switch branches there once (git checkout) to rerun the post-checkout hook, after riff resync in the main checkout if that hook is missing`);
    } catch (error) { notes.push(`linked worktree ${worktree}: unreadable ${CLAUDE_SETTINGS} (${String(error.message).split('\n')[0]})`); }
  }
  return notes;
}

export const checks = [
  { order: 60, check: ({ root, add }) => { for (const result of claudeDoctor(root)) add(...result); } },
  { order: 131, check: ({ root, add }) => { for (const note of worktreeSettingsGaps(root)) add('warn', 'worktree settings', note); } },
];
