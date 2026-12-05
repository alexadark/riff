import { fail, parseOptions } from '../core/cli.mjs';
import { gitRoot } from '../core/git.mjs';
import { withLock } from '../core/lock.mjs';
import { readState } from '../core/state.mjs';
import { deferredEntries, listLine, resolveDeferred } from '../deferred.mjs';

export const usage = { lifecycle: [
    "riff deferred list",
    "riff deferred resolve V-0001 --evidence FILE --status pass|fail",
  ] };

function list(root) {
  const entries = deferredEntries(readState(root));
  process.stdout.write(entries.length ? `${entries.map(listLine).join('\n')}\n` : 'The deferred queue is empty.\n');
}

function resolve(root, tokens) {
  const options = parseOptions(tokens);
  const id = options._[0];
  if (!id) throw new Error('riff deferred resolve requires an entry id, such as V-0001');
  withLock(root, () => {
    const entry = resolveDeferred(root, readState(root), id, { evidence: options.evidence, status: options.status });
    process.stdout.write(`${entry.id} ${entry.status === 'pass' ? 'passed' : 'failed and stays listed as needing a correction'}; evidence ${entry.evidence.file} (sha256 ${entry.evidence.sha256.slice(0, 12)}).\n`);
  });
}

export function main(tokens) {
  try {
    const root = gitRoot();
    const action = tokens[0] ?? 'list';
    if (action === 'list') list(root);
    else if (action === 'resolve') resolve(root, tokens.slice(1));
    else throw new Error('use riff deferred list or riff deferred resolve ID --evidence FILE --status pass|fail');
  } catch (error) { fail(error.message); }
}
