import { spawnSync } from 'node:child_process';
import { now, optionRequired } from '../core/cli.mjs';
import { receiptFor } from '../core/evidence.mjs';
import { event } from '../core/events.mjs';
import { candidateTree } from '../core/git.mjs';
import { activePhase, saveState, setActiveWave } from '../core/state.mjs';

// Takes a phase id; the wave command reads the state and resolves the phase first.
export const takesPhase = true;

export const usage = { wave: [
    "riff wave checkpoint phase-1 --summary \"Verified outcome\" --next \"Next action and references\"",
  ] };

export function checkpointPhase(root, state, phase, options) {
  activePhase(state, phase);
  const summary = optionRequired(options, 'summary').trim();
  const next = optionRequired(options, 'next').trim();
  const candidate = candidateTree(root);
  const head = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: root, encoding: 'utf8' });
  let references = ['PROJECT.md', 'ROADMAP.yaml', 'taste.md'];
  if (state.discovery?.files?.length) references = [...new Set([...references, ...state.discovery.files])];
  phase.checkpoint = {
    version: 1,
    phase: phase.id,
    head: head.status === 0 ? head.stdout.trim() : null,
    candidate,
    summary,
    next,
    references,
    validation: phase.validation ? { candidate: phase.validation.candidate, status: phase.validation.status, evidence: phase.validation.evidence ?? null } : null,
    reviews: Object.fromEntries(['functional', 'security'].map((type) => [type, receiptFor(root, phase, type) ? { candidate: receiptFor(root, phase, type).candidate, status: receiptFor(root, phase, type).status, evidence: receiptFor(root, phase, type).evidence ?? null } : null])),
    at: now(),
  };
  setActiveWave(state, phase.id);
  saveState(root, state);
  event(root, 'phase_checkpoint', { phase: phase.id, candidate, references });
  process.stdout.write(`Checkpoint saved for ${phase.id} at ${candidate}.\n`);
}

export function main({ root, state, options, phase }) {
  checkpointPhase(root, state, phase, options);
}
