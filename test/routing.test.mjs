import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { cleanup, gitCommit, REPOSITORY, writeJson } from './helpers/cli.mjs';
import { HOSTS_DIR, hostIntegrations, withHostProject } from './helpers/hosts.mjs';

test.after(cleanup);

const RIFF = path.join(REPOSITORY, 'riff');
const catalog = JSON.parse(readFileSync(path.join(RIFF, 'references', 'model-profiles.json'), 'utf8'));
const hosts = hostIntegrations();
const routing = await import(pathToFileURL(path.join(RIFF, 'lib', 'routing.mjs')).href);
const agentModules = await Promise.all(hosts.filter((host) => host.files.agents).map(async (host) => ({ name: host.name, module: await import(pathToFileURL(host.files.agents).href) })));

// Splits like the neutrality test, so riff-x, X_DIR and xSettings all yield the host word.
const words = (text) => text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

test('the catalog maps every role to a profile of the catalog for each host integration', () => {
  assert.deepEqual(routing.WORKER_ROLES, ['read', 'bounded-change', 'whole-phase', 'hard-diagnosis']);
  assert.deepEqual(routing.ROLE_NAMES, [...routing.WORKER_ROLES, 'functional-review', 'security-review', 'delivery-review', 'discovery-review']);
  const profiles = new Set(catalog.profiles.map((profile) => profile.id));
  for (const { name } of hosts) {
    const table = catalog.roles?.hosts?.[name];
    assert.ok(table, `the catalog has no role table for host ${name}`);
    for (const role of routing.ROLE_NAMES) assert.ok(profiles.has(table[role]), `${name}: role ${role} names ${table[role]}, which isn't a catalog profile`);
  }
  // The routing module and the routing reference name roles only: no host name and no model identifier.
  const models = catalog.profiles.flatMap((profile) => [profile.model, profile.id]);
  for (const file of ['riff/lib/routing.mjs', 'riff/references/model-routing.md']) {
    const text = readFileSync(path.join(REPOSITORY, file), 'utf8');
    for (const model of models) assert.ok(!text.toLowerCase().includes(model.toLowerCase()), `${file} names ${model}`);
    const tokens = new Set(words(text));
    for (const { name } of hosts) assert.ok(!tokens.has(name), `${file} names the host ${name}`);
  }
});

test('a worker action gets the profile of the facts host, a project override, and the brief path', () => {
  const [first, second] = hosts.map((host) => host.name);
  const facts = (extra = {}) => ({ stateDir: '.riff-data', ...extra });
  const phase = { id: 'P-001' };
  const table = (host) => catalog.roles.hosts[host];
  const cases = [
    ['build on the first host', 'build', facts({ routing: { host: first } }), { role: 'whole-phase', profile: table(first)['whole-phase'], brief: '.riff-data/briefs/P-001.md' }],
    ['fix on the first host', 'fix', facts({ routing: { host: first } }), { role: 'bounded-change', profile: table(first)['bounded-change'], brief: '.riff-data/briefs/P-001.md' }],
    ['a project override for every host', 'build', facts({ routing: { host: first, roles: { 'whole-phase': 'custom_profile' } } }), { role: 'whole-phase', profile: 'custom_profile', brief: '.riff-data/briefs/P-001.md' }],
    ['a host without a role table', 'build', facts({ routing: { host: 'unknown-host' } }), { role: 'whole-phase', profile: null, brief: '.riff-data/briefs/P-001.md' }],
    ['no host detected', 'build', facts({ routing: { host: null } }), { role: 'whole-phase', profile: null, brief: '.riff-data/briefs/P-001.md' }],
    ['another action', 'activate', facts({ routing: { host: first } }), { role: null, profile: null, brief: null }],
  ];
  if (second) cases.push(['an override for one host leaves the other on the catalog', 'build', facts({ routing: { host: second, roles: { 'whole-phase': { [first]: 'custom_profile' } } } }), { role: 'whole-phase', profile: table(second)['whole-phase'], brief: '.riff-data/briefs/P-001.md' }]);
  for (const [label, action, input, expected] of cases) assert.deepEqual(routing.workerFor(action, phase, input), expected, label);
  assert.equal(routing.profileFor('read', facts({ routing: { host: first } })), table(first).read);
  assert.equal(routing.profileFor('hard-diagnosis', facts({ routing: { host: first } })), table(first)['hard-diagnosis']);
});

test('the review table: security for a sensitive phase or a sensitive path, functional always, delta or full by size', () => {
  const phase = (extra = {}) => ({ id: 'P-001', sensitive: false, ...extra });
  const facts = (changed, routingExtra = {}) => ({ stateDir: '.riff-data', phases: { 'P-001': { changed } }, routing: { host: null, sensitivePaths: ['src/billing'], ...routingExtra } });
  const cases = [
    ['plain phase, ordinary paths', phase(), facts(['src/app.js']), ['functional'], null],
    ['sensitive phase', phase({ sensitive: true }), facts(['src/app.js']), ['functional', 'security'], null],
    ['a sensitive path touched', phase(), facts(['src/billing/charge.js']), ['functional', 'security'], null],
    ['a prefix that only shares letters', phase(), facts(['src/billing-docs.md']), ['functional'], null],
    ['delta for every type', phase(), facts(['src/app.js'], { delta: { 'P-001': { functional: true } } }), ['functional'], 'delta'],
    ['full when a type has no delta', phase({ sensitive: true }), facts(['src/app.js'], { delta: { 'P-001': { functional: true, security: false } } }), ['functional', 'security'], 'full'],
    ['no routing facts: the phase flag alone', phase({ sensitive: true }), { stateDir: '.riff-data', phases: {} }, ['functional', 'security'], null],
  ];
  for (const [label, item, input, types, mode] of cases) {
    const result = routing.reviewsFor(item, input);
    assert.deepEqual([result.types, result.mode], [types, mode], label);
  }
});

test('worker agent files are generated from the catalog for every host integration, and none is stale', () => {
  for (const host of hosts) assert.ok(host.files.agents, `host ${host.name} has no agents integration under ${path.relative(REPOSITORY, HOSTS_DIR)}/agents`);
  for (const { name, module } of agentModules) {
    const expected = module.agentFiles(catalog);
    const regenerate = `run node ${path.relative(REPOSITORY, hosts.find((host) => host.name === name).files.agents)}`;
    assert.ok(expected.length > 0, `${name} generates no agent file`);
    assert.ok(existsSync(module.AGENTS_DIR), `${name}: ${module.AGENTS_DIR} is missing; ${regenerate}`);
    const committed = readdirSync(module.AGENTS_DIR).filter((file) => statSync(path.join(module.AGENTS_DIR, file)).isFile() && file.endsWith(module.AGENT_EXTENSION)).sort();
    assert.deepEqual(committed, expected.map((agent) => agent.file).sort(), `${name}: the agent files differ from the catalog; ${regenerate}`);
    for (const agent of expected) assert.equal(readFileSync(path.join(module.AGENTS_DIR, agent.file), 'utf8'), agent.content, `${name}: ${agent.file} is stale; ${regenerate}`);
    // One file per profile the host's role table names, each fixing that profile's model.
    for (const role of routing.ROLE_NAMES.filter((item) => routing.WORKER_ROLES.includes(item))) {
      const id = catalog.roles.hosts[name][role];
      const profile = catalog.profiles.find((item) => item.id === id);
      const agent = expected.find((item) => item.profile === id);
      assert.ok(agent, `${name}: no agent file for ${id}`);
      assert.ok(agent.content.includes(profile.model), `${name}: ${agent.file} doesn't fix the model of ${id}`);
    }
  }
});

test('on each stand-in host, riff next returns the worker profile of that host and the brief path for a build', async () => {
  for (const { name, module } of agentModules) {
    await withHostProject(name, (project) => {
      project.install();
      writeJson(path.join(project.root, 'ROADMAP.yaml'), { version: 1, project: { name: 'Fixture' }, phases: [{ id: 'P-001', title: 'First', outcome: 'Visible result', priority: 'P1', done_when: ['It works'], verify: ['Open the page and see it'] }] });
      assert.equal(gitCommit(project.root, '--allow-empty', '-m', 'base').status, 0);
      project.run('wave', 'sync');
      project.run('wave', 'activate', 'P-001');
      const action = JSON.parse(project.run('next', '--json'));
      assert.equal(action.action, 'build', JSON.stringify(action));
      assert.deepEqual([action.role, action.profile, action.brief], ['whole-phase', catalog.roles.hosts[name]['whole-phase'], '.riff-data/briefs/P-001.md']);
      assert.ok(!existsSync(path.join(project.root, action.brief)), 'riff next writes no brief');
    }, { env: module.SESSION_ENV });
  }
});
