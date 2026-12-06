import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fail, parseOptions, riffVersion, run } from '../core/cli.mjs';
import { AUTONOMY_MODES } from '../core/config.mjs';
import { gitRoot } from '../core/git.mjs';
import { frameworkDirFor, frameworkTarget, LEGACY_STATE_DIR, pathsFor, PLUGIN_ROOT, readJson, stateDirFor } from '../core/paths.mjs';
import { CLAUDE_COMPACT_WINDOW, CLAUDE_SETTINGS } from '../hosts/hooks/claude.mjs';
import { legacyStateOwnership, reportMigration } from '../install/migrate.mjs';
import { initCheck, installationPreflight } from '../install/preflight.mjs';
import { syncManaged } from '../install/sync.mjs';

export const usage = [
  "riff init [--project-root PATH] [--git-init] [--configure] [--non-interactive] [--autonomy loop|guided]",
  "riff init --check [--json]   (prerequisites only; changes nothing)",
];

function ensureGitRepository(candidate, allowNonEmpty) {
  if (existsSync(candidate)) {
    try { run('git', ['rev-parse', '--show-toplevel'], { cwd: candidate }); return; } catch {}
    const entries = readdirSync(candidate).filter((name) => name !== '.DS_Store');
    if (entries.length && !allowNonEmpty) fail(`not inside a Git repository: ${candidate}\nRun git init first, or riff init --git-init to create the repository in this folder.`);
  } else mkdirSync(candidate, { recursive: true });
  run('git', ['init', '-q'], { cwd: candidate });
  process.stdout.write(`Created a Git repository in ${candidate}.\n`);
}

async function choose(terminal, prompt, choices, defaultValue) {
  const effectiveDefault = choices.some((choice) => choice.value === defaultValue) ? defaultValue : choices[0].value;
  process.stdout.write(`\n${prompt}\n`);
  choices.forEach((choice, index) => process.stdout.write(`  ${index + 1}. ${choice.label}${choice.value === effectiveDefault ? ' (recommended)' : ''}\n`));
  while (true) {
    const defaultIndex = choices.findIndex((choice) => choice.value === effectiveDefault) + 1;
    const answer = (await terminal.question(`Choice [${defaultIndex}]: `)).trim();
    if (!answer) return effectiveDefault;
    const numeric = Number(answer);
    if (Number.isInteger(numeric) && choices[numeric - 1]) return choices[numeric - 1].value;
    const named = choices.find((choice) => choice.value === answer.toLowerCase());
    if (named) return named.value;
    process.stdout.write('Please enter a listed number or value.\n');
  }
}

async function configureInteractively(existing = {}) {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const language = await choose(terminal, 'Conversation language / Langue de conversation', [
      { value: 'fr', label: 'fr, français' },
      { value: 'en', label: 'en, English' },
      { value: 'mix', label: 'mix, follow the user language' },
    ], existing.language ?? 'fr');
    const french = language === 'fr';
    const scope = await choose(terminal, french ? 'Portée du projet' : 'Project scope', [
      { value: 'production', label: french ? 'production, application réelle avec les protections complètes' : 'production, real application with full protections' },
      { value: 'scratch', label: french ? 'scratch, expérimentation locale sans données sensibles' : 'scratch, local experiment without sensitive data' },
    ], existing.project?.scope ?? 'production');
    const artifactLanguage = await choose(terminal, french ? 'Langue du code, des commits et des documents partagés' : 'Language for code, commits, and shared documents', [
      { value: 'en', label: 'en, English' },
      { value: 'fr', label: 'fr, français' },
    ], existing.artifactLanguage ?? 'en');
    const explanation = await choose(terminal, french ? "Niveau d'explication" : 'Explanation level', [
      { value: 'simple', label: french ? 'simple, langage courant' : 'simple, plain language' },
      { value: 'technical', label: french ? 'technical, détails de code et jargon' : 'technical, code details and jargon' },
      { value: 'eli5', label: french ? 'eli5, très accessible et très court' : 'eli5, very accessible and brief' },
    ], existing.preferences?.explanation ?? 'simple');
    const autonomy = await choose(terminal, french ? "Mode d'autonomie" : 'Autonomy mode', [
      { value: 'loop', label: french ? "loop, RIFF continue jusqu'à un vrai blocage" : 'loop, RIFF continues until a real blocker' },
      { value: 'guided', label: french ? 'guided, RIFF demande confirmation entre les phases' : 'guided, RIFF asks between phases' },
    ], existing.preferences?.autonomy ?? 'loop');
    return { language, scope, artifactLanguage, explanation, autonomy, configured: true };
  } finally {
    terminal.close();
  }
}

async function cmdInit(tokens) {
  const options = parseOptions(tokens);
  if (options.check === true) {
    const candidate = path.resolve(options.project_root ?? process.cwd());
    let root;
    try { root = path.resolve(run('git', ['rev-parse', '--show-toplevel'], { cwd: candidate })); } catch { fail(`not inside a Git repository: ${candidate}`); }
    const result = initCheck(root);
    if (options.json === true) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    else process.stdout.write([
      `RIFF ${riffVersion()} init check for ${root} (nothing was changed)`,
      `RIFF source: ${PLUGIN_ROOT}`,
      ...(result.problems.length ? ['Problems (init would fail or break something):', ...result.problems.map((line) => `- ${line}`)] : ['No blocking problem.']),
      ...(result.notes.length ? ['Notes:', ...result.notes.map((line) => `- ${line}`)] : []),
      'init will touch:', ...result.touches.map((line) => `- ${line}`),
      `Without a terminal, init defaults to ${result.nonInteractiveDefaults}.`,
      '',
    ].join('\n'));
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  if (options.autonomy && !AUTONOMY_MODES.has(options.autonomy)) fail('--autonomy must be loop or guided');
  const candidate = path.resolve(options.project_root ?? process.cwd());
  ensureGitRepository(candidate, options.git_init);
  const root = gitRoot(candidate);
  if (root !== candidate) fail(`--project-root must be the Git root (${root})`);
  try { installationPreflight(root); } catch (error) { fail(error.message); }
  const existing = readJson(pathsFor(root).config, false) ?? (legacyStateOwnership(root).owned ? readJson(path.join(root, LEGACY_STATE_DIR, 'config.json'), false) : null) ?? {};
  const needsConfiguration = !existing.onboarding?.completedAt;
  if (options.scope && !['scratch', 'production'].includes(options.scope)) fail('--scope must be scratch or production');
  let configuration = { language: options.language, autonomy: options.autonomy, scope: options.scope };
  if (!options.non_interactive && process.stdin.isTTY && process.stdout.isTTY && (options.configure || needsConfiguration)) {
    process.stdout.write('RIFF project configuration\nPress Enter to accept each recommended choice.\n');
    configuration = await configureInteractively({
      ...existing,
      language: options.language ?? existing.language,
      preferences: { ...(existing.preferences ?? {}), autonomy: options.autonomy ?? existing.preferences?.autonomy },
    });
  }
  try {
    if (existing.project?.scope === 'scratch' && configuration.scope === 'production') throw new Error('use promote for a reviewed scratch-to-production transition');
    const result = syncManaged(root, { ...configuration, recordApproval: options.record_hooks_approved });
    reportMigration(result.migration);
  } catch (error) { fail(error.message); }
  const config = readJson(pathsFor(root).config);
  process.stdout.write(`RIFF ${riffVersion()} initialized in ${root}\nConfiguration: conversation=${config.language}, artifacts=${config.artifactLanguage ?? 'en'}, scope=${config.project?.scope ?? 'production'}, explanation=${config.preferences?.explanation ?? 'simple'}, autonomy=${config.preferences?.autonomy ?? 'loop'}.\nFramework: ${frameworkDirFor(root)} -> ${frameworkTarget(root)}\nState: project-local in ${stateDirFor(root)}/.\nProduct artifacts: shared PROJECT.md and ROADMAP.yaml are preserved.\nGit hooks: pre-commit and commit-msg chained with existing hooks.\nClaude Code: hooks, compaction at ${CLAUDE_COMPACT_WINDOW} tokens and the riff plugin in ${CLAUDE_SETTINGS}; skills run as /riff:wave, /riff:start. If riff doctor reports the marketplace missing, run once per machine: claude plugin marketplace add ${frameworkTarget(root)}\nCodex: hooks in .codex/hooks.json, skills under .agents/skills/riff-*, agents through the folder link .codex/agents/riff and the $riff:* plugin namespace. ${config.hooks?.source === 'system' ? 'Hooks use the installed system policy; no per-hook approval is required after configuration reload.' : 'Open /hooks in Codex, review the local hooks, then run riff doctor --record-hooks-approved.'}\nPaths and state of the original RIFF framework (.riff, .riff-state) were not created or replaced.\n`);
}

export const main = cmdInit;
