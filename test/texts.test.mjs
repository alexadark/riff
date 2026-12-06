// Checks the texts of the skills: each rule is written once, skills name roles rather than models or
// hosts, and every `riff` command they mention exists in `riff --help`.
//
// A sentence is a run of words ending with . ! or ?, or a list item or line without one. Markdown marks
// are dropped and case is ignored before two sentences are compared.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { CLI, REPOSITORY } from './helpers/cli.mjs';
import { hostIntegrations } from './helpers/hosts.mjs';

const SKILLS = path.join(REPOSITORY, 'riff', 'skills');
const REFERENCES = path.join(REPOSITORY, 'riff', 'references');
const MIN_WORDS = 12;

function skillTexts() {
  return Object.fromEntries(readdirSync(SKILLS)
    .filter((name) => existsSync(path.join(SKILLS, name, 'SKILL.md')))
    .sort()
    .map((name) => [`riff/skills/${name}/SKILL.md`, readFileSync(path.join(SKILLS, name, 'SKILL.md'), 'utf8')]));
}

export function sentences(text) {
  return text
    .split(/\n\s*\n|\n(?=\s*(?:[-*]|\d+\.)\s)|\n(?=#)/)
    .flatMap((block) => block.replace(/\s*\n\s*/g, ' ').split(/(?<=[.!?])\s+(?=[`*(A-Z0-9])/))
    .map((sentence) => sentence.replace(/^\s*(?:[-*]|\d+\.|#+)\s+/, '').replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim().toLowerCase())
    .filter((sentence) => sentence.split(' ').filter((word) => /[a-z0-9]/.test(word)).length >= MIN_WORDS);
}

export function repeatedSentences(texts) {
  const seen = new Map();
  for (const [file, text] of Object.entries(texts)) {
    for (const sentence of new Set(sentences(text))) seen.set(sentence, [...(seen.get(sentence) ?? []), file]);
  }
  return [...seen].filter(([, files]) => files.length > 1).map(([sentence, files]) => `${files.join(' and ')}: "${sentence}"`);
}

// Model identifiers, profile ids and model families (the first part of a profile id) of the catalog, and host names.
export function forbiddenNames() {
  const catalog = JSON.parse(readFileSync(path.join(REFERENCES, 'model-profiles.json'), 'utf8'));
  const names = catalog.profiles.flatMap((profile) => [profile.model, profile.id, profile.id.split('_')[0]]);
  return [...new Set([...names, ...hostIntegrations().map((host) => host.name)])].filter(Boolean).map((name) => name.toLowerCase());
}

export function namedModelsOrHosts(text, names = forbiddenNames()) {
  const escape = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.split('\n').flatMap((line, index) => names
    .filter((name) => new RegExp(`(?<![a-z0-9])${escape(name)}(?![a-z0-9])`, 'i').test(line))
    .map((name) => `line ${index + 1} names ${name}: ${line.trim().slice(0, 120)}`));
}

// Each `riff COMMAND [SUBCOMMAND]` inside a code span. Arguments after the subcommand are not checked, so a
// flag without its own usage line (`wave complete --best-attempt`) is matched by its command name.
export function mentionedCommands(text) {
  const commands = [];
  for (const [, span] of text.matchAll(/`([^`\n]+)`/g)) {
    for (const match of span.matchAll(/(?<![\w.-])riff(?:\.mjs)?\s+([a-z][a-z-]*)(?:\s+([a-z][a-z-]*)(?![\w-]))?/g)) {
      commands.push(match[2] ? `${match[1]} ${match[2]}` : match[1]);
    }
  }
  return [...new Set(commands)];
}

export function helpListsCommand(help, command) {
  const [name, sub] = command.split(' ');
  const lines = help.split('\n').map((line) => line.trim()).filter((line) => line.startsWith(`riff ${name} `) || line === `riff ${name}`);
  if (!lines.length) return false;
  if (!sub) return true;
  return lines.some((line) => {
    const next = line.slice(`riff ${name} `.length).split(' ')[0] ?? '';
    return next.replace(/^\[|\]$/g, '').split('|').includes(sub);
  });
}

const helpText = () => execFileSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });

test('the checks find a repeated sentence, a model or host name and a command missing from the help', () => {
  const long = 'Run the validation once on the staged candidate and record the review it prints.';
  assert.deepEqual(repeatedSentences({ a: `Intro.\n\n- ${long}`, b: `${long.replace('Run', '`Run`')} Other.` }), [`a and b: "${long.toLowerCase()}"`]);
  assert.deepEqual(repeatedSentences({ a: 'A short sentence.', b: 'A short sentence.' }), [], 'short sentences may repeat');
  const [model] = forbiddenNames();
  assert.ok(namedModelsOrHosts(`Use ${model.toUpperCase()} here.`).some((line) => line.includes(`names ${model}`)));
  assert.deepEqual(namedModelsOrHosts('Use the reviewer of the role.'), []);
  const help = 'Usage:\n  riff wave [select|validate|complete] ...\n  riff model-advice catalog|show\n  riff status [--json]\n';
  const cases = [
    ['`riff wave validate PHASE --expect-red`', ['wave validate'], true],
    ['`riff status --json`', ['status'], true],
    ['`riff model-advice show`', ['model-advice show'], true],
    ['`riff wave retry`', ['wave retry'], false],
    ['`riff hook`', ['hook'], false],
    ['`node .riff-cli/bin/riff.mjs` and `node <src>/riff/bin/riff.mjs status`', ['status'], true],
  ];
  for (const [text, commands, listed] of cases) {
    assert.deepEqual(mentionedCommands(text), commands, text);
    assert.equal(commands.every((command) => helpListsCommand(help, command)), listed, text);
  }
});

test('no sentence of twelve words or more appears in two skills', () => {
  const repeated = repeatedSentences(skillTexts());
  assert.deepEqual(repeated, [], `Write a shared rule once, in riff/references/operating-contract.md, and link to it:\n${repeated.join('\n')}`);
});

test('no skill names a model or a host', () => {
  const found = Object.entries(skillTexts()).flatMap(([file, text]) => namedModelsOrHosts(text).map((line) => `${file}: ${line}`));
  assert.deepEqual(found, [], `Skills name roles; the catalog riff/references/model-profiles.json maps them:\n${found.join('\n')}`);
});

test('every riff command a skill mentions is listed by riff --help', () => {
  const help = helpText();
  const missing = Object.entries(skillTexts()).flatMap(([file, text]) => mentionedCommands(text)
    .filter((command) => !helpListsCommand(help, command))
    .map((command) => `${file}: riff ${command}`));
  assert.deepEqual(missing, [], `These commands aren't in riff --help:\n${missing.join('\n')}`);
});

test('skills link to the operating contract and name only reference files that exist', () => {
  for (const [file, text] of Object.entries(skillTexts())) {
    assert.ok(text.includes('operating-contract.md'), `${file} doesn't link to the operating contract`);
    for (const [, name] of text.matchAll(/`(?:\.riff-cli\/references\/|references\/)?([a-z-]+(?:\/[a-z-]+)*\.md)`/g)) {
      assert.ok(existsSync(path.join(REFERENCES, name)), `${file} names ${name}, which isn't in riff/references`);
    }
  }
});

test('the wave skill leaves selection, activation, review routing and failures to riff next', () => {
  const wave = readFileSync(path.join(SKILLS, 'wave', 'SKILL.md'), 'utf8');
  assert.ok(wave.includes('riff next --json'), 'the wave skill loops on riff next --json');
  for (const rule of [/wave select/, /wave activate/, /wave park/, /accept-risks/, /review run --type/, /native.subagent/i, /[Nn]ever background a review/, /round limit|failed rounds/]) {
    assert.ok(!rule.test(wave), `the wave skill still describes ${rule}; riff next decides it`);
  }
});
