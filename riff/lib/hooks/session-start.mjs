import { deliveryPolicy, deliverySummary } from '../commands/delivery.mjs';
import { event } from '../core/events.mjs';
import { frameworkDirFor, pathsFor, readJson, stateDirFor } from '../core/paths.mjs';
import { permissionSummary, runContractContext } from '../run-contract.mjs';
import { noteHook } from '../run.mjs';

export function main(root, payload) {
  noteHook(root, payload);
  const config = readJson(pathsFor(root).config, false);
  const state = readJson(pathsFor(root).state, false);
  event(root, 'hook_session_start', { source: payload.source, model: payload.model });
  const active = state?.phases?.find((phase) => phase.status === 'active');
  const context = [`RIFF conversation language: ${config?.language ?? 'en'}; artifact language: ${config?.artifactLanguage ?? 'en'}.`, `Project scope: ${config?.project?.scope ?? 'production'}. Preferences: explanation=${config?.preferences?.explanation ?? 'simple'}, autonomy=${config?.preferences?.autonomy ?? 'loop'}.`, `Use PROJECT.md and ROADMAP.yaml as shared product sources; use ${stateDirFor(root)}/state.json through the RIFF CLI only.`];
  context.push(`For implementation or review, read project taste.md when present and ${frameworkDirFor(root)}/references/taste.md; load only relevant topic and stack rules. For frontend work, read ${frameworkDirFor(root)}/references/taste/frontend.md, apply the relevant design skills and verify the rendered result in the browser. Use the learn-stack skill for reusable stack-convention gaps.`);
  if (config) context.push(`Delivery policy (riff delivery): ${deliverySummary(deliveryPolicy(root, config))}. The owner's instructions and explicit limits for a change override it.`);
  const contract = runContractContext(root);
  if (contract) context.push(contract.error ? `Run contract: ${contract.error}; nothing is granted until it is fixed.` : `Run contract permissions (${contract.file}): ${permissionSummary(contract.permissions)}; a destructive operation is never granted in advance.`);
  if ((config?.preferences?.autonomy ?? 'loop') === 'loop') context.push('Loop autonomy governs waves: make conservative product and technical decisions, follow ready dependencies automatically, and do not request human decisions. Stop only for missing credentials or external access, impossible third-party verification, an unidentifiable destructive target, or failed RIFF validation. Product definition still asks the user: the start and evolve skills interview them, and add-phase asks when its outcome is unclear.');
  else context.push('Guided autonomy: preserve confirmation at product decision boundaries and between phases.');
  if (active) {
    const batch = state.activeWave?.batch?.length > 1 ? ` (built together with ${state.activeWave.batch.filter((id) => id !== active.id).join(', ')})` : '';
    context.push(`Resume interrupted phase ${active.id}${batch}. Load ${frameworkDirFor(root)}/references/operating-contract.md before continuing.`);
    const clip = (text) => String(text).replace(/\s+/g, ' ').slice(0, 300);
    if (active.checkpoint?.summary) context.push(`Last checkpoint: ${clip(active.checkpoint.summary)} Next: ${clip(active.checkpoint.next)} Check it against current files with riff wave context before trusting it.`);
  }
  return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context.join(' ') } };
}
