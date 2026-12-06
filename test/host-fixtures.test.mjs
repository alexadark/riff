import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { cleanup, REPOSITORY } from './helpers/cli.mjs';
import { forEachHost, hostIntegrations, withHostProject } from './helpers/hosts.mjs';

test.after(cleanup);

const hosts = hostIntegrations();

const inside = (dir, target) => target === dir || target.startsWith(`${dir}${path.sep}`);

// Every entry under a folder, without following links.
function entries(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? [file, ...entries(file)] : [file];
  });
}

test('host integrations are listed from the hosts folder', () => {
  assert.ok(hosts.length > 0, 'no host integration found under riff/lib/hosts');
  for (const host of hosts) {
    assert.match(host.name, /^[a-z0-9-]+$/);
    assert.ok(host.files.install, `${host.name} has no install integration`);
    assert.ok(host.files.hooks, `${host.name} has no hooks integration`);
  }
});

for (const { name } of hosts) {
  test(`sample scenario on ${name}: install, registered hooks, one hook call`, () => withHostProject(name, (project) => {
    project.install();
    const hooks = project.registeredHooks();
    const events = new Set(hooks.map((hook) => hook.event));
    assert.ok(events.has('SessionStart'), `${name} registers no SessionStart hook: ${[...events].join(', ')}`);
    assert.ok(hooks.length >= 6, `${name} registers ${hooks.length} RIFF hooks`);

    const call = project.callHook('SessionStart', { source: 'startup' });
    assert.equal(call.status, 0, call.stderr);
    assert.equal(call.json?.hookSpecificOutput?.hookEventName, 'SessionStart', call.stdout);
    assert.match(call.json.hookSpecificOutput.additionalContext, /RIFF/);

    // The integration is a set of thin pointers to the installed copy of the project.
    const installed = realpathSync(path.join(project.root, '.riff-cli'));
    assert.ok(inside(realpathSync(project.env.RIFF_HOME), installed), `.riff-cli -> ${installed} is not an installed version`);
    for (const hook of hooks) {
      assert.match(hook.command, /\.riff-cli\/bin\/riff\.mjs/, `${hook.event} reaches RIFF through .riff-cli`);
      assert.match(hook.command, / hook [a-z-]+ --id riff-managed-hook:[a-z-]+$/, `${hook.event} only calls the CLI`);
    }
    const configuration = [path.join(project.root, `.${name}`), path.join(project.root, '.agents')];
    for (const file of configuration.flatMap(entries)) {
      const link = lstatSync(file).isSymbolicLink();
      if (link) assert.ok(inside(installed, realpathSync(file)), `${path.relative(project.root, file)} resolves outside the installed copy`);
      else if (lstatSync(file).isFile()) assert.ok(!readFileSync(file, 'utf8').includes(REPOSITORY), `${path.relative(project.root, file)} names the working checkout`);
      assert.ok(!(lstatSync(file).isFile() && !link && path.basename(file) === 'SKILL.md'), `${path.relative(project.root, file)} is a copy of a skill`);
    }
    const skillLinks = entries(path.join(project.root, '.agents', 'skills')).filter((file) => path.dirname(file) === path.join(project.root, '.agents', 'skills'));
    assert.ok(skillLinks.every((file) => lstatSync(file).isSymbolicLink()), 'every project skill is a link');
    for (const manifest of entries(path.join(installed, `.${name}-plugin`)).filter((file) => file.endsWith('.json'))) {
      const text = readFileSync(manifest, 'utf8');
      assert.doesNotMatch(text, /"(?:hooks|command|commands|mcpServers)"/, `${name} plugin manifest holds no logic`);
      for (const [, relative] of text.matchAll(/"(\.\/[^"]*)"/g)) {
        const target = path.resolve(installed, relative);
        assert.ok(inside(installed, target) && existsSync(target), `${name} plugin manifest points at ${relative} inside the installed copy`);
      }
    }
  }));
}

test('each host project sees only its own stand-in binary and no ambient host session', async () => {
  const seen = await forEachHost((project) => {
    for (const other of project.hosts) {
      const version = spawnSync(other, ['--version'], { cwd: project.root, encoding: 'utf8', env: project.env });
      if (other === project.host) assert.equal(version.stdout.trim(), `${other} 0.0.0-standin`);
      else assert.equal(version.status, 127, `${other} must look missing in a ${project.host} project`);
    }
    project.reply({ stdout: 'stand-in answer\n', status: 0 });
    const call = spawnSync(project.host, ['exec', '--json'], { cwd: project.root, encoding: 'utf8', env: project.env, input: 'prompt' });
    assert.equal(call.stdout, 'stand-in answer\n');
    assert.deepEqual(project.calls().map(({ host, args, input }) => ({ host, args, input })), [{ host: project.host, args: ['exec', '--json'], input: 'prompt' }]);
    for (const other of project.hosts) {
      const prefix = other.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
      const leaked = Object.keys(project.env).filter((key) => key.startsWith(prefix) && key !== `${prefix}_HOME`);
      assert.deepEqual(leaked, [], `ambient ${other} variables leak into the project`);
    }
    return project.host;
  });
  assert.deepEqual(seen, hosts.map((host) => host.name));
});
