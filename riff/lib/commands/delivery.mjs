import { fail, parseOptions } from '../core/cli.mjs';
import { event } from '../core/events.mjs';
import { gitRoot, localGitConfig } from '../core/git.mjs';
import { withLock } from '../core/lock.mjs';
import { pathsFor, readJson, STATE_DIR, writeJson } from '../core/paths.mjs';
import { localPath } from '../safety.mjs';

export const usage = [
  "riff delivery [--merge standing|ask|none] [--deploy standing|ask|none]",
];

export const DELIVERY_LEVELS = ['standing', 'ask', 'none'];
export const DELIVERY_DEFAULTS = { merge: 'standing', deploy: 'ask' };

// The project's merge and deployment policy. Push follows the same Git settings as worktree-finish.
export function deliveryPolicy(root, config = readJson(pathsFor(root).config, false) ?? {}) {
  const stored = config?.delivery ?? {};
  const level = (key) => DELIVERY_LEVELS.includes(stored[key])
    ? { value: stored[key], source: `${STATE_DIR}/config.json delivery.${key}` }
    : { value: DELIVERY_DEFAULTS[key], source: 'RIFF default' };
  const pushSetting = localGitConfig(root, 'finish.push');
  const pushTo = localGitConfig(root, 'finish.pushTo');
  const pushOff = ['false', 'no', 'off', '0'].includes(String(pushSetting ?? '').toLowerCase());
  const push = pushOff
    ? { value: false, source: 'git config finish.push' }
    : { value: true, ...(pushTo ? { to: pushTo } : {}), source: pushSetting !== null || pushTo ? 'git config finish.push/finish.pushTo' : 'default' };
  return { merge: level('merge'), deploy: level('deploy'), push };
}

export function deliverySummary(policy) {
  return `merge=${policy.merge.value}, deploy=${policy.deploy.value}, push=${policy.push.value ? (policy.push.to ? `to ${policy.push.to}` : 'allowed') : 'off'}`;
}

function cmdDelivery(tokens) {
  const options = parseOptions(tokens);
  const root = gitRoot();
  const print = (value) => process.stdout.write(JSON.stringify(value, null, 2) + '\n');
  for (const key of ['merge', 'deploy']) {
    if (options[key] !== undefined && !DELIVERY_LEVELS.includes(options[key])) throw new Error(`--${key} must be standing, ask or none`);
  }
  if (options.merge === undefined && options.deploy === undefined) { print(deliveryPolicy(root)); return; }
  withLock(root, () => {
    const file = pathsFor(root).config;
    const config = readJson(file, false);
    if (!config) throw new Error('no RIFF configuration in this checkout; onboard the project first (riff init) or keep the defaults');
    if (config.version !== 1) throw new Error('unsupported RIFF configuration');
    config.delivery = { ...(config.delivery ?? {}), ...(options.merge ? { merge: options.merge } : {}), ...(options.deploy ? { deploy: options.deploy } : {}) };
    writeJson(localPath(root, file), config);
    event(root, 'delivery_configured', config.delivery);
    print(deliveryPolicy(root, config));
  });
}

export function main(tokens) {
  try { cmdDelivery(tokens); } catch (error) { fail(error.message); }
}
