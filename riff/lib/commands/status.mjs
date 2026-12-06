import { parseOptions } from '../core/cli.mjs';
import { gitRoot } from '../core/git.mjs';
import { activeLabel, readState } from '../core/state.mjs';
import { dashboardData } from '../dashboard.mjs';

export const usage = [
  "riff status [--json]",
];

function cmdStatus(tokens) {
  const root = gitRoot();
  const data = dashboardData(root);
  if (parseOptions(tokens).json) {
    // `valid` is the gates' proofVerdict for the receipt's phase tree, computed once in dashboardData (receiptValidity).
    const review = (receipt) => receipt && { phase: receipt.phase, status: receipt.status, summary: receipt.summary ?? null, valid: receipt.valid };
    // Stable contract for host integrations; extend, never rename.
    process.stdout.write(`${JSON.stringify({
      schema: 'riff.status/1',
      version: data.version,
      project: { name: data.project.name ?? null, objective: data.project.objective ?? null },
      progress: data.progress,
      active: data.activeWave?.phase ?? null,
      activePhases: data.activeWave ? data.activeWave.batch ?? [data.activeWave.phase] : [],
      next: data.nextReady ? { id: data.nextReady.id, title: data.nextReady.title ?? null } : null,
      humanAction: data.humanAction ?? null,
      phases: readState(root).phases.map((phase) => ({ id: phase.id, title: phase.title ?? null, status: phase.status, ...(phase.acceptance ? { acceptedWithRisks: true } : {}), ...(phase.reviewPending ? { reviewPending: phase.reviewPending.types } : {}), ...(phase.correction ? { correctedBy: phase.correction.id } : {}) })),
      findings: data.securityFindings.filter((finding) => finding.status === 'pending')
        .map((finding) => ({ id: finding.id, severity: finding.severity ?? null, summary: finding.summary ?? null, phase: finding.phase ?? null })),
      reviews: { functional: review(data.reviews.functional), security: review(data.reviews.security) },
    }, null, 2)}\n`);
    return;
  }
  process.stdout.write(`${data.project.name ?? 'Unshaped project'}: ${data.project.objective ?? 'no objective yet'}\n${data.progress.completed}/${data.progress.total} phases completed. Active: ${activeLabel(data.activeWave)}. Next: ${data.nextReady?.id ?? 'none'}.\nHuman action: ${data.humanAction?.reason ?? 'none'}\n`);
}

export const main = cmdStatus;
