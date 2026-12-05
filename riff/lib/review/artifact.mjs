export function toArtifact({ candidate, type, verdict, reviewer, runAt }) {
  return { version: 1, candidate, type, status: verdict.status, summary: verdict.summary, reviewer, evidence: verdict.evidence, findings: verdict.findings, reviewedBy: 'riff review run', runAt };
}
