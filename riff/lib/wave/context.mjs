import { parseOptions, run } from '../core/cli.mjs';
import { candidateTree, gitRoot } from '../core/git.mjs';
import { phaseById, readState } from '../core/state.mjs';
import { currentDiscovery } from '../gates.mjs';
import { describeResult } from '../guardrails.mjs';
import { selectReadyPhase } from '../phase-selection.mjs';
import { failedRounds, reviewLimits } from '../review/rounds.mjs';
import { keptDossierFindings } from '../review/targets/discovery.mjs';
import { runContractContext } from '../run-contract.mjs';

// Parses its own arguments and reads the state without the lock.
export const standalone = true;

export const usage = { wave: [
    "riff wave context [phase-id] [--json]",
  ] };

function cmdContext(tokens) {
  const root = gitRoot();
  const state = readState(root);
  // Output is always JSON; --json is accepted so hosts can ask for it explicitly.
  const requested = parseOptions(tokens)._[0];
  const phase = requested ? phaseById(state, requested) : state.phases.find((item) => item.status === 'active') ?? selectReadyPhase(state.phases);
  const candidate = candidateTree(root);
  const generated = /^(?:\.riff-(?:cli|codex)$|\.riff-(?:data|codex-state)(?:\/|$)|\.agents(?:\/|$)|\.codex(?:\/|$)|\.uxtest(?:\/|$))/;
  const dirty = run('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: root })
    .split('\n').filter(Boolean).some((line) => {
      const relative = line.slice(3).replace(/^\"|\"$/g, '');
      return !generated.test(relative) && (line.startsWith('??') || line[1] !== ' ');
    });
  const checkpoint = phase?.checkpoint ?? null;
  const discovery = currentDiscovery(root, state);
  process.stdout.write(`${JSON.stringify({
    schema: 'riff.wave-context/1',
    phase: phase ? { id: phase.id, title: phase.title, status: phase.status, outcome: phase.outcome, done_when: phase.done_when ?? [], verify: phase.verify ?? [], verificationRequired: phase.verificationRequired ?? null, improvementPassRecorded: Boolean(phase.improvementPass),
      reviewRounds: Object.fromEntries(['functional', 'security'].map((type) => [type, failedRounds(phase, type)])), maxFailedRounds: reviewLimits(root).maxFailedRounds, decisions: phase.decisions ?? [] } : null,
    checkpoint,
    modelAdvice: phase && state.modelAdvice?.phase === phase.id ? state.modelAdvice : null,
    modelAdvicePlan: phase && state.modelAdvicePlan?.phase === phase.id ? state.modelAdvicePlan : null,
    candidate,
    checkpointStale: Boolean(checkpoint && (checkpoint.candidate !== candidate || dirty)),
    discovery: discovery ? { digest: discovery.snapshot.digest, stale: discovery.stale, files: discovery.snapshot.files } : null,
    references: checkpoint?.references ?? discovery?.snapshot.files ?? [],
    guardrails: (phase?.validation?.guardrails ?? []).map((result) => `Guardrail ${describeResult(result)}`),
    runContract: runContractContext(root),
    dossierFindings: phase ? keptDossierFindings(root, phase.id) : [],
  }, null, 2)}\n`);
}

export const main = cmdContext;
