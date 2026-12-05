import { readdirSync, readFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { sha } from '../core/cli.mjs';
import { stateDirFor, writeJson } from '../core/paths.mjs';
import { localPath } from '../safety.mjs';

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

// ---------- Hashes of the artifacts `riff review run` wrote ----------
//
// The record commands accept a review artifact only when its SHA-256 is recorded here (state key
// `review_artifacts`, added lazily: `{ "<sha256>": { file, type, candidate, runAt } }`). `riff review run`
// writes a pending record for each artifact (one file per hash, written whole by rename) before it asks for
// the lock, then merges every pending record into the state under the lock. When it can't take the lock in
// time, its record stays pending and the record command, which runs under the lock, takes it from there.
//
// This is an attestation, not a cryptographic guarantee: it stops a review file written or edited by hand,
// or produced for another candidate, from being recorded through the CLI. Anyone who writes the state
// folder by hand (the state file or a pending record) defeats it, as they could already edit any receipt.

const PENDING_DIR = 'pending-review-hashes';

const pendingDir = (root) => localPath(root, `${stateDirFor(root)}/${PENDING_DIR}`);

// Called only by `riff review run`, right after it wrote the artifact. Returns the recorded hash.
export function noteWrittenArtifact(root, file, { type, candidate, runAt }) {
  const hash = sha(readFileSync(localPath(root, file)));
  writeJson(path.join(pendingDir(root), `${hash}.json`), { hash, file, type, candidate, runAt });
  return hash;
}

function pendingRecords(root) {
  let names;
  try { names = readdirSync(pendingDir(root)); } catch { return []; }
  return names.filter((name) => /^[0-9a-f]{64}\.json$/.test(name)).flatMap((name) => {
    const file = path.join(pendingDir(root), name);
    try {
      const record = JSON.parse(readFileSync(file, 'utf8'));
      return record.hash === name.slice(0, 64) ? [{ file, record }] : [];
    } catch { return []; }
  });
}

const entryOf = ({ file, type, candidate, runAt }) => ({ file, type, candidate, runAt: runAt ?? null });

// Moves every pending record into the state. The caller holds the lock, saves the state, then calls the
// returned function to remove the merged pending files.
export function mergeWrittenArtifacts(root, state) {
  const pending = pendingRecords(root);
  if (!pending.length) return null;
  state.review_artifacts ??= {};
  for (const { record } of pending) state.review_artifacts[record.hash] ??= entryOf(record);
  return () => { for (const { file } of pending) { try { unlinkSync(file); } catch { /* already merged */ } } };
}

// The recorded entry of an artifact hash, or null. A hash still pending is copied into `state` (saved by the
// record command with its receipt); its pending file stays until the next `riff review run` merges it.
export function writtenArtifact(root, state, hash) {
  const recorded = state.review_artifacts?.[hash];
  if (recorded) return recorded;
  const pending = pendingRecords(root).find(({ record }) => record.hash === hash);
  if (!pending) return null;
  state.review_artifacts ??= {};
  state.review_artifacts[hash] = entryOf(pending.record);
  return state.review_artifacts[hash];
}
