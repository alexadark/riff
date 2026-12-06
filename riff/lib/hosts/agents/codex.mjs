import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RIFF_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const AGENTS_DIR = path.join(RIFF_ROOT, 'agents', 'codex');
export const AGENT_EXTENSION = '.toml';

// The environment of a session of this host: Codex sets CODEX_* variables (other than CODEX_HOME, which a user
// may set anywhere) in the commands it runs. SESSION_ENV is a sample session environment for tests with a
// stand-in host.
export const detects = (env) => Object.keys(env).some((key) => key.startsWith('CODEX_') && key !== 'CODEX_HOME');
export const SESSION_ENV = { CODEX_THREAD_ID: 'thread-standin' };

// TOML basic strings accept the escapes JSON writes for a string.
const tomlString = (value) => JSON.stringify(value);

// One Codex agent configuration per OpenAI catalog profile: a config layer with the profile's exact model and
// reasoning effort, read-only profiles in the read-only sandbox, and the worker instructions.
export function agentFiles(catalog) {
  return catalog.profiles.filter((profile) => profile.provider === 'openai').map((profile) => {
    const name = profile.id.replaceAll('_', '-');
    const firstSentence = profile.usage.split(/(?<=\.)\s/)[0];
    const readOnly = profile.readOnly === true;
    const effort = profile.effort && profile.effort !== 'none' ? profile.effort : null;
    const instructions = [
      'You run one bounded package that a parent agent, usually the main RIFF agent, handed you.',
      '',
      ...(readOnly ? ['- You only read: never modify files.'] : []),
      '- When instructions conflict, follow this order: the owner\'s own instructions (their messages and personal AGENTS.md), then the repository\'s rules, then your brief, then this profile, then a RIFF skill.',
      '- Do exactly the package in your brief: its goal, the files you own and how to verify it.',
      '- Run the checks the brief names and report their real output.',
      ...(readOnly ? [] : ['- Work in the worktree and branch your brief names, and commit your package there, on your own branch. Never commit to, merge into or push the integration or default branch: the parent merges your branch. Return a patch instead only when the brief says not to commit.']),
      '- Never run RIFF commands that change project state (`riff init`, `riff resync`, `riff wave`, `riff improve`, `riff lesson record`, `riff lesson prove`, `riff observations review`, `riff discovery review`, `riff incident log`, `riff finish`): list the ones your package needs in your report and the main agent runs them.',
      readOnly ? '- Report what you found, with the sources and checks behind it, and anything left unresolved.' : '- Hand back the worker report your brief describes: branch, commits, the checks you ran with their exit codes, and the facts you had to assume.',
    ].join('\n');
    const lines = [
      `# Generated from riff/references/model-profiles.json by riff/lib/hosts/agents/codex.mjs: edit the catalog, then run node riff/lib/hosts/agents/codex.mjs.`,
      `name = ${tomlString(name)}`,
      `description = ${tomlString(`RIFF worker for catalog profile ${profile.id} (${profile.model}${effort ? `, ${effort} effort` : ''}${readOnly ? ', read-only' : ''}). ${firstSentence} Use when a RIFF dispatch names this profile.`)}`,
      `model = ${tomlString(profile.model)}`,
      ...(effort ? [`model_reasoning_effort = ${tomlString(effort)}`] : []),
      ...(readOnly ? ['sandbox_mode = "read-only"'] : []),
      `developer_instructions = ${tomlString(instructions)}`,
    ];
    return { file: `${name}.toml`, profile: profile.id, content: `${lines.join('\n')}\n` };
  });
}

export function writeAgents(catalog, directory = AGENTS_DIR) {
  const agents = agentFiles(catalog);
  mkdirSync(directory, { recursive: true });
  const wanted = new Set(agents.map((agent) => agent.file));
  for (const file of readdirSync(directory)) if (file.endsWith(AGENT_EXTENSION) && !wanted.has(file)) rmSync(path.join(directory, file));
  for (const agent of agents) writeFileSync(path.join(directory, agent.file), agent.content);
  return agents.map((agent) => agent.file);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const catalog = JSON.parse(readFileSync(path.join(RIFF_ROOT, 'references', 'model-profiles.json'), 'utf8'));
  process.stdout.write(`${writeAgents(catalog).join('\n')}\n`);
}
