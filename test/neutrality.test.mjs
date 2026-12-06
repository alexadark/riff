// Counts model identifiers and host names in riff/ outside the places allowed to hold them.
//
// Model identifiers come from the catalog (each profile's model and id). Host names come from the
// file names under riff/lib/hosts/<kind>/. A new model or host is counted without editing this file.
//
// Allowed places, where nothing is counted:
//   both    the catalog and the agent files generated from it (the AGENTS_DIR of each agents host module)
//   hosts   plugin manifests (riff/.<host>-plugin/), riff/lib/hosts, riff/lib/review/runners and
//           the installer code that handles old names (riff/lib/install/migrate.mjs)
// Everywhere else each file's count is compared with test/neutrality/baseline.json.
//
// A count above the baseline, or a new file with a count, fails with its file and lines. A lower
// count passes and is printed as a baseline that can be lowered. Only the texts phase rewrites the
// baseline: RIFF_NEUTRALITY_RECORD=1 lowers each entry to its current count and never raises one.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { REPOSITORY } from './helpers/cli.mjs';
import { HOSTS_DIR, hostIntegrations } from './helpers/hosts.mjs';

const RIFF = path.join(REPOSITORY, 'riff');
const CATALOG = path.join(RIFF, 'references', 'model-profiles.json');
const BASELINE = path.join(REPOSITORY, 'test', 'neutrality', 'baseline.json');
const relative = (file) => path.relative(REPOSITORY, file).split(path.sep).join('/');

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Splits on punctuation and camelCase so CLAUDE_SETTINGS, claudeAgents and codex-hooks all yield the host word.
const words = (text) => text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

export function modelIdentifiers(catalog = JSON.parse(readFileSync(CATALOG, 'utf8'))) {
  return [...new Set(catalog.profiles.flatMap((profile) => [profile.model, profile.id]).filter(Boolean))].sort((a, b) => b.length - a.length);
}

export function hostNames() {
  return hostIntegrations().map((host) => host.name);
}

async function generatedAgentFolders() {
  const folder = path.join(HOSTS_DIR, 'agents');
  if (!existsSync(folder)) return [];
  const modules = readdirSync(folder).filter((file) => file.endsWith('.mjs')).sort();
  const loaded = await Promise.all(modules.map((file) => import(pathToFileURL(path.join(folder, file)).href)));
  return loaded.map((module) => module.AGENTS_DIR).filter(Boolean).map(relative);
}

export async function allowedPlaces(hosts = hostNames()) {
  const both = [relative(CATALOG), ...(await generatedAgentFolders())];
  const hostsOnly = [
    ...hosts.map((host) => `riff/.${host}-plugin`),
    'riff/lib/hosts',
    'riff/lib/review/runners',
    'riff/lib/install/migrate.mjs',
  ];
  return { both, hostsOnly };
}

const under = (file, places) => places.some((place) => file === place || file.startsWith(`${place}/`));

function scannedFiles() {
  let files;
  try {
    files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'riff'], { cwd: REPOSITORY, encoding: 'utf8' }).split('\0').filter(Boolean);
  } catch {
    const walk = (directory) => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const file = path.join(directory, entry.name);
      if (entry.name === 'node_modules') return [];
      return entry.isDirectory() ? walk(file) : [relative(file)];
    });
    files = walk(RIFF);
  }
  return [...new Set(files)].filter((file) => {
    const absolute = path.join(REPOSITORY, file);
    return existsSync(absolute) && lstatSync(absolute).isFile();
  }).sort();
}

export function countLine(line, models, hosts, countModels = true, countHosts = true) {
  const terms = [];
  let rest = line;
  for (const model of models) {
    const pattern = new RegExp(`(?<![A-Za-z0-9_-])${escape(model)}(?![A-Za-z0-9_-])`, 'gi');
    rest = rest.replace(pattern, () => { if (countModels) terms.push(model); return ' '; });
  }
  if (countHosts) {
    const tokens = words(rest);
    for (const host of hosts) {
      const needle = words(host);
      for (let index = 0; index + needle.length <= tokens.length; index += 1) {
        if (needle.every((word, offset) => tokens[index + offset] === word)) terms.push(host);
      }
    }
  }
  return terms;
}

export async function scan() {
  const models = modelIdentifiers();
  const hosts = hostNames();
  const { both, hostsOnly } = await allowedPlaces(hosts);
  const counts = {};
  const lines = {};
  for (const file of scannedFiles()) {
    if (under(file, both)) continue;
    const countHosts = !under(file, hostsOnly);
    const buffer = readFileSync(path.join(REPOSITORY, file));
    if (buffer.includes(0)) continue;
    buffer.toString('utf8').split('\n').forEach((line, index) => {
      const terms = countLine(line, models, hosts, true, countHosts);
      if (!terms.length) return;
      counts[file] = (counts[file] ?? 0) + terms.length;
      (lines[file] ??= []).push(`${file}:${index + 1}: ${[...new Set(terms)].join(', ')}: ${line.trim().slice(0, 160)}`);
    });
  }
  return { counts, lines, models, hosts };
}

export function compare(counts, baseline) {
  const above = Object.keys(counts).filter((file) => counts[file] > (baseline[file] ?? 0)).sort();
  const lower = Object.keys(baseline).filter((file) => (counts[file] ?? 0) < baseline[file]).sort();
  return { above, lower };
}

const sorted = (object) => Object.fromEntries(Object.entries(object).sort(([a], [b]) => a.localeCompare(b)));

test('model identifiers and host names come from the catalog and the host folders', () => {
  const models = modelIdentifiers();
  const hosts = hostNames();
  assert.ok(models.length > 0 && hosts.length > 0);
  // Model names are blanked before host words, so a model id that contains a host word counts once.
  assert.deepEqual(countLine(`use ${models[0]} here`, models, hosts), [models[0]]);
  for (const host of hosts) {
    const camel = `${host.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())}Settings`;
    assert.equal(countLine(`${host.toUpperCase().replace(/-/g, '_')}_DIR .${host}/x ${camel}`, models, hosts).length, 3, host);
    assert.deepEqual(countLine(`pre${host}post`, models, hosts), [], `${host} inside another word is not counted`);
  }
  assert.deepEqual(countLine(`${models[0]} and ${hosts[0]}`, models, hosts, true, false), [models[0]], 'host-allowed places still count models');
});

test('a count above the baseline or a new file with a count fails; a lower count is listed', () => {
  const { above, lower } = compare({ 'riff/a.mjs': 3, 'riff/new.mjs': 1, 'riff/b.mjs': 1 }, { 'riff/a.mjs': 2, 'riff/b.mjs': 4, 'riff/gone.mjs': 2 });
  assert.deepEqual(above, ['riff/a.mjs', 'riff/new.mjs']);
  assert.deepEqual(lower, ['riff/b.mjs', 'riff/gone.mjs']);
});

test('no file under riff/ holds more model or host names than its baseline', async (t) => {
  const { counts, lines } = await scan();
  if (process.env.RIFF_NEUTRALITY_RECORD === '1') {
    const previous = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : null;
    // The first recording takes today's counts; later ones only lower existing entries.
    const next = previous
      ? Object.fromEntries(Object.entries(previous).map(([file, count]) => [file, Math.min(count, counts[file] ?? 0)]).filter(([, count]) => count > 0))
      : counts;
    writeFileSync(BASELINE, `${JSON.stringify(sorted(next), null, 2)}\n`);
    t.diagnostic(`neutrality baseline recorded in ${relative(BASELINE)}`);
  }
  assert.ok(existsSync(BASELINE), `missing ${relative(BASELINE)}`);
  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
  const { above, lower } = compare(counts, baseline);
  if (lower.length) {
    t.diagnostic(`neutrality: ${lower.length} file(s) can lower their baseline (file: baseline -> now)`);
    for (const file of lower) t.diagnostic(`  ${file}: ${baseline[file]} -> ${counts[file] ?? 0}`);
  } else {
    t.diagnostic('neutrality: no baseline can be lowered');
  }
  const report = above.map((file) => [
    `${file}: ${counts[file]} model or host name(s), baseline ${baseline[file] ?? 0}${baseline[file] === undefined ? ' (new file)' : ''}`,
    ...lines[file].map((line) => `  ${line}`),
  ].join('\n'));
  assert.equal(above.length, 0, `Model or host names outside the catalog and host files went up. Move them into riff/references/model-profiles.json or riff/lib/hosts; never raise the baseline.\n${report.join('\n')}`);
});
