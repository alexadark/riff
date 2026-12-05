import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { localPath, phaseId } from '../safety.mjs';
import { sha } from './cli.mjs';
import { ensureDir, pathsFor, readJson, stateDirFor } from './paths.mjs';

export function storeEvidence(root, kind, bytes) {
  const digest = sha(bytes);
  const file = localPath(root, `${stateDirFor(root)}/evidence/${kind}-${digest}.json`);
  ensureDir(file, true);
  if (!existsSync(file)) writeFileSync(file, bytes, { flag: 'wx' });
  if (sha(readFileSync(file)) !== digest) throw new Error('stored evidence hash mismatch');
  return { path: path.relative(root, file), hash: digest };
}

export function evidenceValid(root, evidence) {
  try { return Boolean(evidence?.path && evidence.hash && sha(readFileSync(localPath(root, evidence.path))) === evidence.hash); }
  catch { return false; }
}

export function receiptFor(root, phase, type) {
  return readJson(localPath(root, path.join(pathsFor(root).receipts, `${phaseId(phase.id)}-${type}.json`)), false);
}
