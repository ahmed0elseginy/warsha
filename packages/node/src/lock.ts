import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { files } from './paths.js';

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Folders locked by this process. A lock file with our own pid is stale unless it is in here. */
const heldHere = new Set<string>();

/**
 * Keeps two nodes from using one data folder, where both would run the same queued side
 * effects. Returns a function that releases the lock.
 */
export function acquireLock(dataDir: string): () => void {
  const file = files.lock(dataDir);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(file, String(process.pid), { flag: 'wx' });
      heldHere.add(file);
      return () => {
        heldHere.delete(file);
        rmSync(file, { force: true });
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const pid = Number(readFileSync(file, 'utf8'));
      // An empty file (a node that died while writing it) reads as 0, which is no process.
      if (Number.isInteger(pid) && pid > 0 && (pid === process.pid ? heldHere.has(file) : isRunning(pid))) {
        throw new Error(`A Warsha node is already running on this data folder (process ${pid}).`, { cause: error });
      }
      // Left behind by a node that did not stop cleanly.
      rmSync(file, { force: true });
    }
  }
  throw new Error(`Could not take the lock file ${file}.`);
}
