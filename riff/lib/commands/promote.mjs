import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fail, now, optionRequired, parseOptions, run } from '../core/cli.mjs';
import { storeEvidence } from '../core/evidence.mjs';
import { event } from '../core/events.mjs';
import { candidateTree, gitRoot } from '../core/git.mjs';
import { withLock } from '../core/lock.mjs';
import { pathsFor, readJson, writeJson } from '../core/paths.mjs';
import { readState } from '../core/state.mjs';
import { reviewArtifact } from '../gates.mjs';
import { readRoadmap, SENSITIVE_WORDS } from '../roadmap.mjs';
import { localPath } from '../safety.mjs';

export const usage = { lifecycle: [
    "riff promote [--apply --architecture FILE --roadmap FILE --functional FILE [--security FILE]]",
  ] };

function cmdPromote(tokens) {
  const options = parseOptions(tokens);
  const root = gitRoot();
  const config = readJson(pathsFor(root).config);
  if (config.project?.scope === 'production') { process.stdout.write('Already production scope.\n'); return; }
  if (config.project?.scope !== 'scratch') throw new Error('promotion requires a scratch-scoped project');
  const candidate = candidateTree(root);
  if (!options.apply) { process.stdout.write(`Promotion candidate: ${candidate}\nPrepare PROJECT.md, ROADMAP.yaml and taste.md, stage changes, then supply independent architecture, roadmap and functional review artifacts with --apply; include security for sensitive boundaries.\n`); return; }
  for (const file of ['PROJECT.md', 'ROADMAP.yaml', 'taste.md']) if (!readFileSync(localPath(root, file), 'utf8').trim()) throw new Error(`missing production artifact ${file}`);
  readRoadmap(root);
  for (const file of ['PROJECT.md', 'ROADMAP.yaml', 'taste.md']) run('git', ['cat-file', '-e', `${candidate}:${file}`], { cwd: root });
  run('git', ['diff', '--exit-code'], { cwd: root });
  const state = readState(root);
  if (state.phases.some((phase) => ['active', 'parked', 'blocked', 'awaiting_human'].includes(phase.status))) throw new Error('resolve active work and blockers before scope promotion');
  const architecture = reviewArtifact(root, optionRequired(options, 'architecture'), candidate, 'architecture', 'pass');
  const roadmap = reviewArtifact(root, optionRequired(options, 'roadmap'), candidate, 'roadmap', 'pass');
  const functional = reviewArtifact(root, optionRequired(options, 'functional'), candidate, 'functional', 'pass');
  const sensitive = state.phases.some((phase) => phase.sensitive) || SENSITIVE_WORDS.test(readFileSync(path.join(root, 'PROJECT.md'), 'utf8'));
  const security = sensitive ? reviewArtifact(root, optionRequired(options, 'security'), candidate, 'security', 'pass') : null;
  config.project.scope = 'production';
  config.promotion = { candidate, at: now(), architecture: storeEvidence(root, 'architecture', architecture.bytes), roadmap: storeEvidence(root, 'roadmap', roadmap.bytes), functional: storeEvidence(root, 'functional', functional.bytes), security: security ? storeEvidence(root, 'security', security.bytes) : null };
  const ledger = localPath(root, 'INCIDENTS.md');
  if (!existsSync(ledger)) writeFileSync(ledger, '# Production incidents\n\nAppend-only incident history.\n', { flag: 'wx' });
  writeJson(localPath(root, pathsFor(root).config), config);
  event(root, 'scope_promoted', { candidate });
  process.stdout.write('Scope promoted from scratch to production. Existing phases preserved. No deployment performed.\n');
}

export function main(tokens) {
  try { withLock(gitRoot(), () => cmdPromote(tokens)); } catch (error) { fail(error.message); }
}
