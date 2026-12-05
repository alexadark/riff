import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { localPath } from '../safety.mjs';
import { stateDirFor } from './paths.mjs';

export function withLock(root, action) {
  const directory = localPath(root, stateDirFor(root));
  mkdirSync(directory, { recursive: true });
  return withFileLock(path.join(directory, 'write.lock'), action);
}

export function withFileLock(lock, action) {
  mkdirSync(path.dirname(lock), { recursive: true });
  let fd;
  for (let attempt = 0; attempt < 2; attempt++) {
    try { fd = openSync(lock, 'wx', 0o600); break; }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const stat = lstatSync(lock);
      const record = JSON.parse(readFileSync(lock, 'utf8'));
      if (!stat.isFile() || !Number.isInteger(record.pid) || record.pid <= 0) throw new Error('invalid RIFF lock; inspect it before recovery');
      try { process.kill(record.pid, 0); throw new Error(`RIFF is busy in process ${record.pid}; retry after it finishes`); }
      catch (probe) { if (probe.code !== 'ESRCH') throw probe; }
      const current = lstatSync(lock);
      if (current.ino !== stat.ino || current.dev !== stat.dev) throw new Error('RIFF lock changed during recovery');
      unlinkSync(lock);
    }
  }
  if (fd === undefined) throw new Error('could not acquire RIFF lock');
  writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  const owned = lstatSync(lock);
  closeSync(fd);
  const release = () => {
    try { const stat = lstatSync(lock); if (stat.ino === owned.ino && stat.dev === owned.dev) unlinkSync(lock); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  };
  process.once('exit', release);
  const finish = () => { process.removeListener('exit', release); release(); };
  try {
    const result = action();
    if (result && typeof result.then === 'function') return result.finally(finish);
    finish();
    return result;
  } catch (error) { finish(); throw error; }
}

// Concurrent reviews (and other sessions) finish at random moments; a short state write waits its turn.
export function withLockRetry(root, action, attempts = 120) {
  for (let attempt = 1; ; attempt += 1) {
    try { return withLock(root, action); }
    catch (error) {
      if (attempt >= attempts || !/RIFF is busy/.test(error.message)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
}
