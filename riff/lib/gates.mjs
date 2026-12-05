import { existsSync, readFileSync } from 'node:fs';
import { run, sha } from './core/cli.mjs';
import { evidenceValid, receiptFor } from './core/evidence.mjs';
import { stateDirFor } from './core/paths.mjs';
import { TERMINAL_PHASE_STATES } from './core/state.mjs';
import { observationList } from './dashboard.mjs';
import { DISCOVERY_MANIFEST, discoverySnapshot } from './delivery-contract.mjs';
import { improvementPassError } from './improvements.mjs';
import { REVIEW_TYPES } from './review/prompt.mjs';
import { inside, localPath } from './safety.mjs';

export function reviewArtifact(root, file, candidate, type, status) {
  const bytes = readFileSync(localPath(root, file));
  const artifact = JSON.parse(bytes);
  if (artifact.version !== 1 || artifact.candidate !== candidate || artifact.type !== type || artifact.status !== status || typeof artifact.reviewer?.id !== 'string' || !artifact.reviewer.id.trim() || artifact.reviewer.independent !== true || !Array.isArray(artifact.evidence) || !artifact.evidence.length || artifact.evidence.some((item) => typeof item !== 'string' || !item.trim()) || !Array.isArray(artifact.findings)) throw new Error('review artifact needs current candidate, matching type/status, independent reviewer identity, evidence and findings');
  if (status === 'pass' && artifact.findings.some((finding) => ['HIGH', 'CRITICAL'].includes(String(finding.severity).toUpperCase()))) throw new Error('passing review cannot contain blocking findings');
  // Bridge types must come from `riff review run`, or declare the native-subagent fallback and why the bridge could not run.
  if (REVIEW_TYPES.includes(type)) {
    const fromBridge = artifact.reviewedBy === 'riff review run' && inside(localPath(root, `${stateDirFor(root)}/reviews`), localPath(root, file));
    const fallback = artifact.reviewedBy === 'native-subagent' && typeof artifact.fallbackReason === 'string' && artifact.fallbackReason.trim();
    if (!fromBridge && !fallback) throw new Error(`${type} review artifact must be the file riff review run wrote under ${stateDirFor(root)}/reviews/, or a native fallback with "reviewedBy": "native-subagent" and a "fallbackReason"`);
  }
  return { artifact, bytes, hash: sha(bytes) };
}

export function discoveryEnrolled(root, state) {
  if (state.discovery) return true;
  try { return existsSync(localPath(root, DISCOVERY_MANIFEST)); }
  catch { return true; }
}

export function storedReviewValid(root, receipt, type, candidate) {
  if (!receipt || receipt.candidate !== candidate || receipt.status !== 'pass' || receipt.type !== type || !evidenceValid(root, receipt.evidence)) return false;
  try {
    const artifact = JSON.parse(readFileSync(localPath(root, receipt.evidence.path), 'utf8'));
    return artifact.version === 1 && artifact.candidate === candidate && artifact.type === type && artifact.status === 'pass'
      && typeof artifact.reviewer?.id === 'string' && artifact.reviewer.id.trim() && artifact.reviewer.independent === true
      && Array.isArray(artifact.evidence) && artifact.evidence.length > 0 && artifact.evidence.every((item) => typeof item === 'string' && item.trim())
      && Array.isArray(artifact.findings) && !artifact.findings.some((finding) => ['HIGH', 'CRITICAL'].includes(String(finding.severity).toUpperCase()));
  } catch { return false; }
}

export function discoveryGate(root, state) {
  if (!discoveryEnrolled(root, state)) return null;
  let snapshot;
  try { snapshot = discoverySnapshot(root); }
  catch (error) { throw new Error(`enrolled project discovery is invalid: ${error.message}`); }
  if (!state.discovery) throw new Error('enrolled project requires discovery snapshot and independent review before activation');
  if (state.discovery.manifest !== DISCOVERY_MANIFEST || state.discovery.digest !== snapshot.digest) throw new Error('discovery snapshot is stale; run discovery snapshot and obtain a fresh review');
  if (!storedReviewValid(root, state.discovery.review, 'discovery', snapshot.digest)) throw new Error('enrolled project requires an intact passing discovery review');
  return snapshot;
}

export function currentDiscovery(root, state) {
  if (!discoveryEnrolled(root, state)) return null;
  const snapshot = discoverySnapshot(root);
  return { snapshot, stale: !state.discovery || state.discovery.digest !== snapshot.digest || !storedReviewValid(root, state.discovery?.review, 'discovery', snapshot.digest) };
}

export function requireValidation(root, phase, candidate) {
  const validation = phase.validation;
  if (!validation || validation.status !== 'pass' || !validation.executed || validation.candidate !== candidate || !evidenceValid(root, validation.evidence)) throw new Error('a successful executed validation for this exact candidate is required');
  if (!evidenceValid(root, validation.verification)) throw new Error('verification report is missing or changed');
  if (phase.verificationRequired && (!validation.verification || validation.verification.verdict !== 'PASS')) throw new Error('this phase requires passing verification evidence');
  return validation;
}

// Planning documents: the files of the recorded dossier snapshot in a project with a manifest, else
// PROJECT.md and ROADMAP.yaml. Never a pattern: a file that changes behavior must not pass as planning.
export function planningDocuments(root, state) {
  if (!discoveryEnrolled(root, state)) return ['PROJECT.md', 'ROADMAP.yaml'];
  return Array.isArray(state.discovery?.files) ? state.discovery.files.filter((file) => typeof file === 'string') : [];
}

// Paths that differ between two trees, both sides of a rename included; null when Git can't compare them.
function changedFiles(root, from, to) {
  try { return run('git', ['diff', '--name-only', '--no-renames', '-z', from, to], { cwd: root }).split('\0').filter(Boolean); }
  catch { return null; }
}

// The tree whose recorded validation and reviews hold for `tree`: the validated tree when the two differ
// only in planning documents (`files` lists them), else `tree` itself, which then needs its own evidence.
export function evidenceTreeFor(root, state, phase, tree) {
  const validated = phase.validation?.candidate;
  if (!validated || validated === tree) return { tree, files: [] };
  const files = changedFiles(root, validated, tree);
  const planning = new Set(planningDocuments(root, state));
  return files?.length && files.every((file) => planning.has(file)) ? { tree: validated, files } : { tree, files: [] };
}

export function pendingObservationError(state) {
  const observations = observationList(state).filter((finding) => finding.status === 'pending');
  // Only HIGH and CRITICAL observations block completion; lower ones stay listed in the dashboard.
  for (const finding of observations) {
    const severity = String(finding.severity ?? 'INFO').toUpperCase();
    if (['HIGH', 'CRITICAL'].includes(severity)) return `pending ${severity} observation ${finding.id} blocks completion`;
  }
  return null;
}

export function requireEnrolledCompletionGates(root, state, phase) {
  if (!discoveryEnrolled(root, state)) return;
  discoveryGate(root, state);
  const observationError = pendingObservationError(state);
  if (observationError) throw new Error(observationError);
}

export function requireImprovementPass(state, phase) {
  const error = improvementPassError(state, phase);
  if (error) throw new Error(error);
}

export const reviewTypesFor = (phase) => (phase.sensitive ? ['functional', 'security'] : ['functional']);

export function checkTerminalPhaseEvidence(root, state) {
  if (state.phases.some((phase) => !TERMINAL_PHASE_STATES.has(phase.status))) throw new Error('unfinished phases remain');
  for (const phase of state.phases.filter((phase) => phase.status === 'completed')) {
    const { tree } = evidenceTreeFor(root, state, phase, run('git', ['rev-parse', `${phase.commit}^{tree}`], { cwd: root }));
    requireValidation(root, phase, tree);
    for (const type of reviewTypesFor(phase)) {
      const receipt = receiptFor(root, phase, type);
      if (phase.acceptance?.source === 'owner' && phase.acceptance.commit === phase.commit && phase.acceptance.waived.some((entry) => entry.type === type)) continue;
      if (receipt?.status !== 'pass' || receipt.candidate !== tree || !evidenceValid(root, receipt.evidence)) throw new Error(`phase ${phase.id} lacks intact ${type} evidence`);
    }
    run('git', ['merge-base', '--is-ancestor', phase.commit, 'HEAD'], { cwd: root });
  }
}
