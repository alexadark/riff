import { copyFileSync, existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fail, optionRequired, parseOptions, run, sha } from '../core/cli.mjs';
import { event } from '../core/events.mjs';
import { gitCommonDir, gitRoot } from '../core/git.mjs';
import { withLock } from '../core/lock.mjs';
import { ensureDir, readJson, stateDirFor } from '../core/paths.mjs';
import { activePhases, readState, saveState, setActiveWave, TERMINAL_PHASE_STATES, validateState } from '../core/state.mjs';
import { observationList } from '../dashboard.mjs';
import { canRunBeside } from '../phase-selection.mjs';
import { NORMALIZED_PLAN_FIELDS } from '../roadmap.mjs';
import { localPath, phaseId } from '../safety.mjs';

export const usage = { lifecycle: [
    "riff state import --from WORKTREE_PATH --phase phase-1 [--dry-run]",
  ] };

// Copies one file from another checkout into this one when it is missing; an existing file is kept.
function importFile(root, source, relative, dryRun, copied) {
  const from = path.join(source, relative);
  if (!existsSync(from) || !lstatSync(from).isFile()) return;
  const to = localPath(root, relative);
  if (existsSync(to)) return;
  copied.push(relative);
  if (dryRun) return;
  ensureDir(to, true);
  copyFileSync(from, to);
}

// Merges one phase's record and its evidence from a worktree checkout of the same repository.
// State resolution is unchanged: each checkout keeps its own .riff-data until this explicit import.
function cmdState(tokens) {
  if (tokens[0] !== 'import') throw new Error('use riff state import --from WORKTREE_PATH --phase ID [--dry-run]');
  const options = parseOptions(tokens.slice(1));
  const root = gitRoot();
  const source = gitRoot(path.resolve(String(optionRequired(options, 'from'))));
  const id = phaseId(optionRequired(options, 'phase'));
  const dryRun = options.dry_run === true;
  if (realpathSync(source) === realpathSync(root)) throw new Error('--from is this checkout; pass the worktree that holds the phase state');
  if (gitCommonDir(source) !== gitCommonDir(root)) throw new Error('--from must be a worktree of this repository');
  const sourceDir = path.join(source, stateDirFor(source));
  if (!existsSync(path.join(sourceDir, 'state.json')) || lstatSync(sourceDir).isSymbolicLink()) throw new Error(`no RIFF state in ${sourceDir}`);
  const theirs = readJson(path.join(sourceDir, 'state.json'));
  validateState(theirs);
  const incoming = theirs.phases.find((phase) => phase.id === id);
  if (!incoming) throw new Error(`phase ${id} is not in the worktree state`);
  withLock(root, () => {
    const state = readState(root);
    const index = state.phases.findIndex((phase) => phase.id === id);
    if (index < 0) throw new Error(`phase ${id} is not in this checkout's state; run riff wave sync first`);
    const current = state.phases[index];
    if (TERMINAL_PHASE_STATES.has(current.status) && JSON.stringify(current) !== JSON.stringify(incoming)) throw new Error(`phase ${id} is already ${current.status} here; its history is not overwritten`);
    const otherActive = activePhases(state).filter((phase) => phase.id !== id);
    if (incoming.status === 'active' && otherActive.length && !canRunBeside(current, otherActive)) throw new Error(`phase ${otherActive[0].id} is active here; finish or park it before importing active phase ${id}, or give both phases owns paths that don't overlap`);
    if (incoming.commit) {
      try { run('git', ['cat-file', '-e', `${incoming.commit}^{commit}`], { cwd: root }); }
      catch { throw new Error(`commit ${incoming.commit} of phase ${id} is not in this repository`); }
    }
    const report = { phase: id, from: source, status: `${current.status} -> ${incoming.status}`, findings: 0, improvements: 0, observationReviews: 0, files: [] };
    // Plan fields stay this checkout's: only execution history comes from the worktree.
    const plan = Object.fromEntries(NORMALIZED_PLAN_FIELDS.filter((field) => Object.hasOwn(current, field)).map((field) => [field, current[field]]));
    state.phases[index] = { ...incoming, ...plan, done_when: current.done_when?.length ? current.done_when : incoming.done_when, verify: current.verify?.length ? current.verify : incoming.verify };
    const known = new Set((state.securityFindings ?? []).map((finding) => JSON.stringify(finding)));
    for (const finding of (theirs.securityFindings ?? []).filter((item) => item?.phase === id && !known.has(JSON.stringify(item)))) { state.securityFindings.push(finding); report.findings += 1; }
    const improvementIds = new Set((state.improvements ?? []).map((item) => item.id));
    for (const item of (theirs.improvements ?? []).filter((entry) => entry?.phase === id && !improvementIds.has(entry.id))) { state.improvements = [...(state.improvements ?? []), item]; report.improvements += 1; }
    const observationIds = new Set(observationList(theirs).filter((finding) => finding.phase === id).map((finding) => finding.id));
    for (const [observation, review] of Object.entries(theirs.observationReviews ?? {})) {
      if (!observationIds.has(observation)) continue;
      const mine = state.observationReviews?.[observation];
      if (mine && String(mine.at) >= String(review.at)) continue;
      state.observationReviews = { ...(state.observationReviews ?? {}), [observation]: review };
      report.observationReviews += 1;
    }
    const history = new Set((state.observationHistory ?? []).map((entry) => JSON.stringify(entry)));
    const addedHistory = (theirs.observationHistory ?? []).filter((entry) => observationIds.has(entry.id) && !history.has(JSON.stringify(entry)));
    if (addedHistory.length) state.observationHistory = [...(state.observationHistory ?? []), ...addedHistory];
    if (theirs.lastValidation?.phase === id && (!state.lastValidation || String(state.lastValidation.at) <= String(theirs.lastValidation.at))) state.lastValidation = theirs.lastValidation;
    for (const type of ['functional', 'security']) {
      const review = theirs.reviews?.[type];
      if (review?.phase === id && (!state.reviews[type] || String(state.reviews[type].reviewedAt) <= String(review.reviewedAt))) state.reviews[type] = review;
    }
    if (incoming.status === 'active' && !otherActive.length) state.activeWave = theirs.activeWave?.phase === id ? { ...theirs.activeWave } : null;
    setActiveWave(state, state.activeWave?.phase ?? id);
    if (theirs.humanAction?.phase === id) state.humanAction = theirs.humanAction;
    else if (state.humanAction?.phase === id) state.humanAction = null;
    if (incoming.status === 'completed' && incoming.commit) state.lastCommit = incoming.commit;
    // Evidence: receipts, content-addressed evidence copies, the validation report and its manifest.
    const stateDir = stateDirFor(root);
    const sourceState = path.relative(source, sourceDir);
    const receipts = ['functional', 'security'].map((type) => `receipts/${id}-${type}.json`);
    for (const receipt of receipts) {
      const from = path.join(sourceDir, receipt);
      if (!existsSync(from)) continue;
      const to = localPath(root, path.join(stateDir, receipt));
      if (existsSync(to) && sha(readFileSync(to)) === sha(readFileSync(from))) continue;
      report.files.push(path.join(stateDir, receipt));
      if (!dryRun) { ensureDir(to, true); copyFileSync(from, to); }
    }
    const evidencePaths = [incoming.validation?.evidence?.path, ...receipts.map((receipt) => readJson(path.join(sourceDir, receipt), false)?.evidence?.path)].filter(Boolean);
    for (const evidence of evidencePaths) {
      const name = path.basename(evidence);
      const from = path.join(sourceState, 'evidence', name);
      const to = path.join(stateDir, 'evidence', name);
      if (existsSync(path.join(source, from)) && !existsSync(localPath(root, to))) {
        report.files.push(to);
        if (!dryRun) { ensureDir(localPath(root, to), true); copyFileSync(path.join(source, from), localPath(root, to)); }
      }
    }
    const reportPath = incoming.validation?.verification?.path;
    if (reportPath && /^\.uxtest\/runs\/[^/]+\//.test(reportPath)) {
      const runDir = path.dirname(reportPath);
      if (existsSync(path.join(source, runDir))) for (const entry of readdirSync(path.join(source, runDir))) importFile(root, source, path.join(runDir, entry), dryRun, report.files);
    }
    const manifest = incoming.validation?.verificationManifest?.path;
    if (manifest && !path.isAbsolute(manifest)) importFile(root, source, manifest, dryRun, report.files);
    validateState(state);
    if (!dryRun) {
      saveState(root, state);
      event(root, 'state_imported', { ...report, files: report.files.length });
    }
    let ancestor = true;
    if (incoming.commit) { try { run('git', ['merge-base', '--is-ancestor', incoming.commit, 'HEAD'], { cwd: root }); } catch { ancestor = false; } }
    process.stdout.write(`${dryRun ? 'Dry run, nothing written. Would import' : 'Imported'} phase ${id} from ${source}: ${report.status}; ${report.findings} finding(s), ${report.improvements} improvement(s), ${report.observationReviews} observation decision(s), ${report.files.length} file(s).\n${report.files.map((file) => `  ${file}\n`).join('')}${ancestor ? '' : `Commit ${incoming.commit.slice(0, 12)} is not in this checkout's HEAD yet; merge the worktree branch before riff finish --check.\n`}`);
  });
}

export function main(tokens) {
  try { cmdState(tokens); } catch (error) { fail(error.message); }
}
