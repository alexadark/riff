import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fail, now, parseOptions } from '../core/cli.mjs';
import { event } from '../core/events.mjs';
import { gitRoot } from '../core/git.mjs';
import { withLock } from '../core/lock.mjs';
import { pathsFor, readJson, writeJson } from '../core/paths.mjs';
import { readState, saveState } from '../core/state.mjs';
import { loadCatalog, MODES, recommend } from '../model-advice.mjs';
import { recommendPlan } from '../model-advice-plan.mjs';
import { localPath } from '../safety.mjs';

export const usage = { advice: [
    "riff model-advice catalog|show",
    "riff model-advice configure --mode off|local|jev [--allow-jev-summary]",
    "riff model-advice recommend|plan --input FILE|- [--mode off|local|jev] [--allow-jev-summary] [--reason TEXT]",
  ] };

async function cmdModelAdvice(tokens) {
  const [action = 'show', ...args] = tokens;
  const options = parseOptions(args);
  const allowed = { catalog: [], show: [], configure: ['mode', 'allow_jev_summary'], recommend: ['input', 'mode', 'allow_jev_summary', 'reason'], plan: ['input', 'mode', 'allow_jev_summary', 'reason'] }[action];
  if (!allowed || options._.length || Object.keys(options).some((k) => k !== '_' && !allowed.includes(k))) throw new Error('use model-advice catalog|show|configure|recommend|plan with supported options');
  if (options.allow_jev_summary !== undefined && options.allow_jev_summary !== true) throw new Error('--allow-jev-summary is a flag');
  if (options.mode !== undefined && !MODES.includes(options.mode)) throw new Error('mode must be off, local or jev');
  const print = (value) => process.stdout.write(JSON.stringify(value, null, 2) + '\n');
  if (action === 'catalog') { print(loadCatalog()); return; }
  const root = gitRoot();
  const files = pathsFor(root);
  const readConfig = () => readJson(localPath(root, files.config));
  const preference = (config) => config.preferences?.modelAdvice ?? { mode: 'off', allowJevSummary: false };
  if (action === 'show') { const state = readState(root); print({ preference: preference(readConfig()), advice: state.modelAdvice ?? null, plan: state.modelAdvicePlan ?? null }); return; }
  await withLock(root, async () => {
    const config = readConfig();
    if (config.version !== 1) throw new Error('unsupported RIFF configuration');
    if (action === 'configure') {
      if (!MODES.includes(options.mode)) throw new Error('configure requires --mode off|local|jev');
      if (options.mode === 'jev' && options.allow_jev_summary !== true) throw new Error('persistent Jev requires --allow-jev-summary: curated task summaries will be sent to OpenRouter');
      config.preferences ??= {};
      config.preferences.modelAdvice = { mode: options.mode, allowJevSummary: options.mode === 'jev' };
      writeJson(localPath(root, files.config), config);
      event(root, 'model_advice_configured', config.preferences.modelAdvice);
      print(config.preferences.modelAdvice);
      return;
    }
    if (typeof options.input !== 'string') throw new Error(`${action} requires --input FILE|-`);
    if (options.input !== '-' && (path.isAbsolute(options.input) || options.input.split(/[\\/]/).includes('..'))) throw new Error('advice input must be project-relative without parent traversal');
    const bytes = readFileSync(options.input === '-' ? 0 : localPath(root, options.input), 'utf8');
    if (Buffer.byteLength(bytes) > 16384) throw new Error('advice input exceeds 16 KiB; supply a curated summary');
    let raw;
    try { raw = JSON.parse(bytes); } catch { throw new Error('advice input must be valid JSON'); }
    const state = readState(root);
    if (raw?.phase != null && !state.phases.some((p) => p.id === raw.phase)) throw new Error('advice phase is not in current RIFF state');
    const pref = preference(config);
    const mode = options.mode ?? pref.mode;
    const stateKey = action === 'plan' ? 'modelAdvicePlan' : 'modelAdvice';
    const result = await (action === 'plan' ? recommendPlan : recommend)(raw, {
      mode, previous: state[stateKey] ?? null,
      allowJev: options.allow_jev_summary === true || (pref.mode === 'jev' && pref.allowJevSummary === true),
      reason: options.reason ?? null,
    });
    // Advice and observed identity never overwrite the review model or wave gates.
    if (!result.reused) {
      result.recordedAt = now();
      state[stateKey] = result;
      saveState(root, state);
      event(root, action === 'plan' ? 'model_advice_plan' : 'model_advice', {
        phase: result.phase, policyVersion: result.policyVersion, fingerprint: result.fingerprint,
        origin: result.origin, status: result.status, requestedMode: mode,
        profile: result.profile ?? null, providerStatus: result.providerStatus,
        reevaluationReason: result.reevaluationReason ?? options.reason ?? null, cost: result.callCost ?? result.jev?.cost ?? null,
        ...(action === 'plan' ? { roles: result.roles.map((r) => ({ id: r.id, profile: r.advice.profile ?? null, origin: r.advice.origin, providerStatus: r.advice.providerStatus, dispatch: r.dispatch.status })), providerCalls: result.providerCalls } : {}),
      });
    } else {
      const normalizedRecord = { ...result, reused: false };
      if (JSON.stringify(state[stateKey]) !== JSON.stringify(normalizedRecord)) {
        state[stateKey] = normalizedRecord;
        saveState(root, state);
      }
    }
    print(result);
  });
}

export async function main(tokens) {
  try { await cmdModelAdvice(tokens); } catch (error) { fail(error.message); }
}
