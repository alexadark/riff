import path from 'node:path';
import { fail, optionRequired, parseOptions } from '../core/cli.mjs';
import { event } from '../core/events.mjs';
import { candidateTree, gitRoot } from '../core/git.mjs';
import { withLock } from '../core/lock.mjs';
import { verificationEvidence, writeReport } from '../report.mjs';

export const usage = { lifecycle: [
    "riff report --evidence .riff-data/verification.json",
  ] };

function cmdReport(tokens) {
  const root = gitRoot();
  const options = parseOptions(tokens);
  const candidate = candidateTree(root);
  const evidence = verificationEvidence(root, optionRequired(options, 'evidence'), candidate);
  const report = writeReport(root, { title: evidence.manifest.title ?? 'Verification report', candidate, phase: options.phase ?? 'verification', evidence });
  event(root, 'verification_report', report);
  process.stdout.write(`${path.join(root, report.path)}\n${report.verdict}\n`);
}

export function main(tokens) {
  try { withLock(gitRoot(), () => cmdReport(tokens)); } catch (error) { fail(error.message); }
}
