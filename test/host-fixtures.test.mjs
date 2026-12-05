import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { cleanup } from './helpers/cli.mjs';
import { forEachHost, hostIntegrations, withHostProject } from './helpers/hosts.mjs';

test.after(cleanup);

const hosts = hostIntegrations();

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
