import { closeSync, constants, fstatSync, openSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs';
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
/**
 * Folders that hold keys wherever they sit, the same ones the sandbox covers in a home folder.
 * Every file under one is hidden.
 */
const SECRET_DIR = /(^|\/)(\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.password-store|\.config\/(gh|gcloud|op|hub|rclone|git)|\.terraform\.d|\.cargo|\.pki|\.claude)\//i;
const SECRET_FILE = /(^|\/)(\.envrc|\.vault-token|\.s3cfg|\.Xauthority|\.ICEauthority|\.claude\.json)$/i;
/** Folders a walk of a folder without Git never goes into. */
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '.cache', 'target', '.venv', 'venv', '__pycache__']);

export function isHidden(path: string): boolean {
  const plain = path.replaceAll('\\', '/');
  return SECRET_NAME.test(plain) || SECRET_FILE.test(plain) || SECRET_DIR.test(plain);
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

const isGit = (part: string): boolean => part.toLowerCase() === '.git';

/**
 * Reads one file of a place for a client. Only a path the place's listing shows can be read,
 * so a file Git ignores stays out of reach even by name. The path must stay inside the place
 * and outside `.git` once every link in it is resolved, and a file whose name marks a secret
 * is refused. The file is opened without following a link and checked through what was opened,
 * so it cannot be swapped between the checks and the read.
 */
export function readInPlace(base: string, path: string, listed: ReadonlySet<string>): ReadResult {
  const parts = path.split('/');
  if (path === '' || isAbsolute(path) || path.includes('\0') || path.includes('\\') || parts.some((p) => p === '..' || p === '.' || p === '' || isGit(p))) {
    return { ok: false, note: 'That is not a file of this place.' };
  }
  if (isHidden(path)) return { ok: false, note: 'This file may hold keys or passwords, so it is not shown.' };
  if (!listed.has(path)) return { ok: false, note: 'That is not a file of this place.' };
  let real: string;
  let root: string;
  try {
    root = realpathSync(base);
    real = realpathSync(join(base, path));
  } catch {
    return { ok: false, note: 'This file is not there any more.' };
  }
  const inside = relative(root, real);
  const insideParts = inside.split(sep);
  if (inside === '' || inside.startsWith('..') || isAbsolute(inside) || insideParts.some(isGit)) return { ok: false, note: 'That is not a file of this place.' };
  if (isHidden(insideParts.join('/'))) return { ok: false, note: 'This file may hold keys or passwords, so it is not shown.' };
  let fd: number;
  let size: number;
  try {
    const expected = statSync(real);
    if (!expected.isFile()) return { ok: false, note: 'That is not a file.' };
    // O_NONBLOCK keeps a pipe swapped in from holding the node; O_NOFOLLOW refuses a link.
    fd = openSync(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.dev !== expected.dev || opened.ino !== expected.ino) {
      closeSync(fd);
      return { ok: false, note: 'This file changed while it was being read. Try again.' };
    }
    size = opened.size;
  } catch {
    return { ok: false, note: 'This file is not there any more.' };
  }
  const length = Math.min(size, MAX_READ);
  const buffer = Buffer.alloc(length);
  let got: number;
  try {
    got = readSync(fd, buffer, 0, length, 0);
  } finally {
    closeSync(fd);
  }
  if (got < length) return { ok: false, note: 'This file changed while it was being read. Try again.' };
  if (buffer.subarray(0, 8000).includes(0)) return { ok: false, note: 'This is not a text file.' };
  return { ok: true, text: buffer.toString('utf8'), size, truncated: size > MAX_READ };
}
