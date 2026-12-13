import { randomBytes } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { localPath } from '../safety.mjs';
import { stateDirFor } from './paths.mjs';

// Exit code of a command that couldn't take the lock within its limit (EX_TEMPFAIL): nothing it would have
// written under the lock was written, and running it again later is safe.
export const LOCK_BUSY_EXIT = 75;

const BUSY = 'RIFF_LOCK_BUSY';

// True for the error a lock held by a live process gives, as opposed to a damaged or changed lock.
export const isLockBusy = (error) => error?.code === BUSY;

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function withLock(root, action) {
  const directory = localPath(root, stateDirFor(root));
  mkdirSync(directory, { recursive: true });
  return withFileLock(path.join(directory, 'write.lock'), action);
}

// The lock's whole content is written to a private file first, then linked into place: the link fails when a
// lock exists, so taking the lock stays exclusive, and a reader never finds a lock file without its content.
function createLock(lock) {
  const temporary = `${lock}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(temporary, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { flag: 'wx', mode: 0o600 });
  try { linkSync(temporary, lock); return true; }
  catch (error) { if (error.code === 'EEXIST') return false; throw error; }
  finally { unlinkSync(temporary); }
}

// A lock that can't be read (permissions, a folder in its place, damaged content) is never removed: it may belong
// to a live process. Only a lock that vanished meanwhile (ENOENT) lets the caller try again.
function readLock(lock) {
  let stat;
  try { stat = lstatSync(lock); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`invalid RIFF lock (${error.code ?? error.message}); inspect it before recovery`);
  }
  let record = null;
  try { record = JSON.parse(readFileSync(lock, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; }
  if (!stat.isFile() || !Number.isInteger(record?.pid) || record.pid <= 0) throw new Error('invalid RIFF lock; inspect it before recovery');
  return { stat, pid: record.pid };
}

// Whether a process is alive. EPERM means it exists but belongs to another user: alive.
function processAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (probe) { if (probe.code === 'ESRCH') return false; if (probe.code === 'EPERM') return true; throw probe; }
}

/**
 * Whether a live process holds the lock file. False when there is no lock or when the process that wrote it is gone
 * (a crash left it; the next command that takes the lock removes it). A lock that can't be read counts as held.
 * For commands that only need to know whether to wait, such as relink and the state folder migration.
 */
export function lockHeld(lock) {
  try {
    const held = readLock(lock);
    return held ? processAlive(held.pid) : false;
  } catch { return true; }
}

// Reads a lock another process holds. Busy when its process is alive; removed when the process is gone (a
// crash left it), so the caller can try again.
function inspectLock(lock) {
  const held = readLock(lock);
  if (!held) return;
  const { stat, pid } = held;
  if (processAlive(pid)) throw Object.assign(new Error(`RIFF is busy in process ${pid}; retry after it finishes`), { code: BUSY });
  let current;
  try { current = lstatSync(lock); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if (current.ino !== stat.ino || current.dev !== stat.dev) throw new Error('RIFF lock changed during recovery');
  unlinkSync(lock);
}

export function withFileLock(lock, action) {
  mkdirSync(path.dirname(lock), { recursive: true });
  let taken = false;
  for (let attempt = 0; attempt < 2 && !taken; attempt++) {
    taken = createLock(lock);
    if (!taken) inspectLock(lock);
  }
  if (!taken) throw new Error('could not acquire RIFF lock');
  const owned = lstatSync(lock);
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

// Takes the lock, waiting up to `waitMs` while a live process holds it. Past the wait it throws the busy
// error (`isLockBusy`); any other lock error is thrown at once.
export function withLockWithin(root, waitMs, action, pollMs = 250) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try { return withLock(root, action); }
    catch (error) {
      if (!isLockBusy(error) || Date.now() + pollMs > deadline) throw error;
      pause(pollMs);
    }
  }
}

// Concurrent reviews (and other sessions) finish at random moments; a short state write waits its turn.
export function withLockRetry(root, action, attempts = 120) {
  return withLockWithin(root, (attempts - 1) * 250, action);
}
