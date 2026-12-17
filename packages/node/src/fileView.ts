import { lstatSync, openSync, readSync, closeSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import * as git from './git.js';

/** The most files one listing returns. */
export const MAX_FILES = 5000;
/** The most of one file that is sent to a client. */
export const MAX_READ = 512 * 1024;

/**
 * Names that hold keys or passwords. Such a file is listed, so the tree is honest, but it is
 * never read for a client: the sandbox hides these from agents, and the files view does too.
 */
const SECRET_NAME = /(^|\/)(\.env(\.[^/]*)?|[^/]*\.(pem|key|p12|pfx|keystore|jks|kdbx)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|credentials(\.[a-z]+)?|keystore\.properties|[^/]*secrets?[^/]*)$/i;
/** Folders a walk of a folder without Git never goes into. */
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '.cache', 'target', '.venv', 'venv', '__pycache__']);

export function isHidden(path: string): boolean {
  return SECRET_NAME.test(path.replaceAll('\\', '/'));
}

export interface Listing {
  files: { path: string; hidden: boolean }[];
  truncated: boolean;
}

/** Lists a place's files. `worktree` is the task's copy, or null for the project folder. */
export async function listPlace(root: string, worktree: string | null, useGit: boolean): Promise<Listing> {
  const names = useGit ? await git.listFiles(root, worktree) : walk(worktree ?? root);
  // Plain code-point order, the same on every machine whatever its language.
  names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const truncated = names.length > MAX_FILES;
  const files = names.slice(0, MAX_FILES).map((path) => ({ path: path.replaceAll('\\', '/'), hidden: isHidden(path) }));
  return { files, truncated };
}

function walk(base: string): string[] {
  const found: string[] = [];
  const visit = (dir: string): void => {
    if (found.length > MAX_FILES) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      // Links are not followed: one could lead out of the folder.
      if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) visit(full);
      else if (entry.isFile()) found.push(relative(base, full).split(sep).join('/'));
    }
  };
  visit(base);
  return found;
}

export type ReadResult =
  | { ok: true; text: string; size: number; truncated: boolean }
  | { ok: false; note: string };

/**
 * Reads one file of a place for a client. The path must stay inside the place once every
 * link in it is resolved, and a file whose name marks a secret is refused.
 */
export function readInPlace(base: string, path: string): ReadResult {
  const parts = path.split('/');
  if (path === '' || isAbsolute(path) || path.includes('\0') || path.includes('\\') || parts.some((p) => p === '..' || p === '.' || p === '' || p === '.git')) {
    return { ok: false, note: 'That is not a file of this place.' };
  }
  if (isHidden(path)) return { ok: false, note: 'This file may hold keys or passwords, so it is not shown.' };
  let real: string;
  let root: string;
  try {
    root = realpathSync(base);
    real = realpathSync(join(base, path));
  } catch {
    return { ok: false, note: 'This file is not there any more.' };
  }
  const inside = relative(root, real);
  if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) return { ok: false, note: 'That is not a file of this place.' };
  if (isHidden(inside.split(sep).join('/'))) return { ok: false, note: 'This file may hold keys or passwords, so it is not shown.' };
  let size: number;
  try {
    const found = statSync(real);
    if (!found.isFile() || lstatSync(real).isSymbolicLink()) return { ok: false, note: 'That is not a file.' };
    size = found.size;
  } catch {
    return { ok: false, note: 'This file is not there any more.' };
  }
  const length = Math.min(size, MAX_READ);
  const buffer = Buffer.alloc(length);
  const fd = openSync(real, 'r');
  try {
    readSync(fd, buffer, 0, length, 0);
  } finally {
    closeSync(fd);
  }
  if (buffer.subarray(0, 8000).includes(0)) return { ok: false, note: 'This is not a text file.' };
  return { ok: true, text: buffer.toString('utf8'), size, truncated: size > MAX_READ };
}
