// Fields the reviewer chain adds at the top of the artifact (prompt fingerprint, RIFF version, skipped
// profiles). They travel with the reviewer identity under a symbol key, so the printed result and the events
// keep their shape.
export const ARTIFACT_FIELDS = Symbol.for('riff.review.artifactFields');

// The artifact keeps the whole validated output, then merges the fields the chain and the review target add.
// A field never replaces one already set: the core fields, then the validated output, win.
export function toArtifact({ candidate, type, verdict, reviewer, runAt, extra = {} }) {
  const { status, summary, evidence, findings, ...output } = verdict;
  const artifact = { version: 1, candidate, type, status, summary, reviewer, evidence, findings, reviewedBy: 'riff review run', runAt };
  for (const source of [output, reviewer?.[ARTIFACT_FIELDS], extra]) {
    for (const [key, value] of Object.entries(source ?? {})) if (!Object.hasOwn(artifact, key)) artifact[key] = value;
  }
  return artifact;
}

// The `<via>:<model>` profile of an artifact, for budgets counted since a date. Artifacts written before
// reviewer identities were recorded carry only `reviewer.id` (`<via>:<model>@<effort>`).
export function artifactProfile(artifact) {
  const reviewer = artifact?.reviewer;
  if (typeof reviewer?.id !== 'string') return null;
  const via = reviewer.route === 'declared' ? 'command' : reviewer.id.split(':')[0];
  if (typeof reviewer.requested_model === 'string') return `${via}:${reviewer.requested_model}`;
  const at = reviewer.id.lastIndexOf('@');
  return at > 0 ? reviewer.id.slice(0, at) : reviewer.id;
}
