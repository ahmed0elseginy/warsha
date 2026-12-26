import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { DiffFile } from '@warsha/contracts';

const MAX_OUTPUT = 64 * 1024 * 1024;
const MAX_PATCH_CHARS = 400_000;
/** Checkpoints are the node's own commits, so they carry its name and not the user's. */
const NODE_IDENTITY = ['-c', 'user.name=Warsha', '-c', 'user.email=warsha@localhost'];

export class GitError extends Error {
  constructor(
    message: string,
    readonly code: number | null,
    readonly stderr: string,
  ) {
    super(message);
  }
}

interface RunOptions {
  env?: Record<string, string>;
  /** Exit codes that are answers, not failures. */
  allow?: number[];
  /** How long the command may take. Ten minutes unless said otherwise. */
  timeoutMs?: number;
}

/** A command that hangs (no network, a helper waiting for a password) is ended, so the work queued behind it goes on. */
const RUN_TIMEOUT_MS = 10 * 60_000;

/** The environment a child gets: ours, minus anything that would point Git somewhere else. */
function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('GIT_')) env[key] = value;
  }
  return { ...env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...extra };
}

function run(command: string, args: string[], cwd: string, options: RunOptions = {}): Promise<{ stdout: string; code: number }> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { cwd, env: cleanEnv(options.env), maxBuffer: MAX_OUTPUT, windowsHide: true, timeout: options.timeoutMs ?? RUN_TIMEOUT_MS },
      (error, stdout, stderr) => {
        if (!error) return resolve({ stdout, code: 0 });
        if (error.killed) return reject(new GitError(`${command} ${args[0] ?? ''} did not finish in time and was stopped.`, null, stderr));
        const code = typeof error.code === 'number' ? error.code : null;
        if (code !== null && options.allow?.includes(code)) return resolve({ stdout, code });
        const detail = stderr.trim() || error.message;
        reject(new GitError(`${command} ${args[0] ?? ''} failed: ${detail}`, code, stderr));
      },
    );
  });
}

/** Git never starts a file-watcher program or a helper transport named by a repository's settings. */
const HARDENED = ['-c', 'core.fsmonitor=false', '-c', 'protocol.ext.allow=never'];
/** In a task's worktree the hooks may be files an agent wrote, so none run there. */
const NO_HOOKS = ['-c', `core.hooksPath=${devNull}`];

/** Git, always called with an argument array and never through a shell (plan 3.13). */
async function git(cwd: string, args: string[], options?: RunOptions): Promise<string> {
  return (await run('git', [...HARDENED, ...args], cwd, options)).stdout.trim();
}

function real(path: string): string {
  let found: string;
  try {
    // The native call also expands Windows short names (RUNNER~1), as Git writes them out.
    found = realpathSync.native(path);
  } catch {
    // The path does not exist; compare it as written.
    found = resolve(path);
  }
  // Windows paths ignore case, and Git writes them with either separator.
  return process.platform === 'win32' ? resolve(found).toLowerCase() : found;
}

/**
 * Finds the worktree's administrative folder from the project's own repository. The
 * `.git` file inside the worktree is never read: an agent works in that folder and could
 * point the file at a repository of its own making, with settings that run programs.
 */
async function adminDir(root: string, worktree: string): Promise<string> {
  const common = resolve(root, await git(root, ['rev-parse', '--git-common-dir']));
  const base = join(common, 'worktrees');
  const wanted = real(worktree);
  for (const name of existsSync(base) ? readdirSync(base) : []) {
    try {
      const pointer = readFileSync(join(base, name, 'gitdir'), 'utf8').trim();
      if (real(dirname(pointer)) === wanted) return join(base, name);
    } catch {
      // Not a worktree entry; look at the next one.
    }
  }
  throw new GitError(`The project's repository does not list ${worktree} as one of its worktrees.`, null, '');
}

/** Git in a task's worktree: repository given explicitly, hooks off. */
async function gitIn(root: string, worktree: string, args: string[], options?: RunOptions): Promise<string> {
  const gitDir = await adminDir(root, worktree);
  return git(worktree, [...NO_HOOKS, '--git-dir', gitDir, '--work-tree', worktree, ...args], options);
}

/**
 * The files of the project folder, or of a task's worktree when it is given: tracked files and
 * new ones Git does not ignore, so build output, dependencies and ignored secrets are left out.
 */
export async function listFiles(root: string, worktree: string | null): Promise<string[]> {
  const args = ['ls-files', '-z', '--cached', '--others', '--exclude-standard'];
  const out = worktree ? await gitIn(root, worktree, args) : await git(root, args);
  return [...new Set(out.split('\0').filter((name) => name.length > 0))];
}

export async function isRepo(path: string): Promise<boolean> {
  const { code, stdout } = await run('git', ['rev-parse', '--is-inside-work-tree'], path, { allow: [128] });
  return code === 0 && stdout.trim() === 'true';
}

export interface RepoInfo {
  /** Null on a detached HEAD or a repository with no commit yet. */
  branch: string | null;
  commit: string | null;
  hasRemote: boolean;
}

export async function repoInfo(root: string): Promise<RepoInfo> {
  const head = await run('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], root, { allow: [1] });
  const branch = await run('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], root, { allow: [1] });
  const remote = await run('git', ['remote', 'get-url', 'origin'], root, { allow: [2, 128] });
  return {
    commit: head.code === 0 ? head.stdout.trim() : null,
    branch: branch.code === 0 ? branch.stdout.trim() : null,
    hasRemote: remote.code === 0,
  };
}

/** Creates the task's branch and worktree. Safe to repeat after a crash. */
export async function createWorktree(root: string, path: string, branch: string, base: string): Promise<void> {
  if (existsSync(join(path, '.git'))) return;
  mkdirSync(dirname(path), { recursive: true });
  await git(root, ['worktree', 'prune']);
  const exists = await run('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], root, { allow: [1] });
  if (exists.code === 0) await git(root, ['worktree', 'add', path, branch]);
  else await git(root, ['worktree', 'add', '-b', branch, path, base]);
}

export async function removeWorktree(root: string, path: string): Promise<void> {
  if (existsSync(path)) await git(root, ['worktree', 'remove', '--force', path]);
  await git(root, ['worktree', 'prune']);
}

/**
 * Writes the working tree (tracked and untracked, minus ignored files) as a tree object
 * without touching the real index, the branch or the files.
 */
async function snapshotTree(root: string, worktree: string): Promise<string> {
  const scratch = await mkdtemp(join(tmpdir(), 'warsha-index-'));
  try {
    const env = { GIT_INDEX_FILE: join(scratch, 'index') };
    await gitIn(root, worktree, ['add', '-A'], { env });
    return await gitIn(root, worktree, ['write-tree'], { env });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export interface Checkpoint {
  commit: string;
  tree: string;
}

/**
 * Saves the worktree as a hidden ref. The commit hangs off HEAD but is on no branch, so
 * the task's branch and the user's branches never gain a commit from it.
 */
export async function saveCheckpoint(root: string, worktree: string, ref: string, message: string): Promise<Checkpoint> {
  const tree = await snapshotTree(root, worktree);
  const head = await gitIn(root, worktree, ['rev-parse', 'HEAD']);
  const commit = await git(root, [...NODE_IDENTITY, 'commit-tree', tree, '-p', head, '-m', message]);
  await git(root, ['update-ref', ref, commit]);
  return { commit, tree };
}

export async function treeOf(root: string, commit: string): Promise<string> {
  return git(root, ['rev-parse', `${commit}^{tree}`]);
}

export interface Diff {
  files: DiffFile[];
  patch: string;
  truncated: boolean;
}

const STATUS: Record<string, DiffFile['status']> = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed' };

/** The change between two commits or trees. `to` omitted means the worktree as it is now. */
export async function diff(root: string, worktree: string, from: string, to?: string): Promise<Diff> {
  const target = to ?? (await snapshotTree(root, worktree));
  const range = [from, target];
  const [names, stats, patch] = await Promise.all([
    git(root, ['diff', '--no-ext-diff', '--no-textconv', '--name-status', '-M', '-z', ...range]),
    git(root, ['diff', '--no-ext-diff', '--no-textconv', '--numstat', '-M', '-z', ...range]),
    git(root, ['diff', '--no-ext-diff', '--no-textconv', '-M', '--no-color', ...range]),
  ]);

  const counts = new Map<string, { additions: number; deletions: number }>();
  const statParts = stats.split('\0').filter((part) => part.length > 0);
  for (let i = 0; i < statParts.length; i += 1) {
    const [added = '0', deleted = '0', path = ''] = (statParts[i] ?? '').split('\t');
    const count = { additions: Number(added) || 0, deletions: Number(deleted) || 0 };
    // A rename lists an empty path, then the old and the new name as separate fields.
    if (path === '') {
      counts.set(statParts[i + 2] ?? '', count);
      i += 2;
    } else {
      counts.set(path, count);
    }
  }

  const files: DiffFile[] = [];
  const nameParts = names.split('\0').filter((part) => part.length > 0);
  for (let i = 0; i < nameParts.length; i += 1) {
    const code = (nameParts[i] ?? '').charAt(0);
    const renamed = code === 'R' || code === 'C';
    const path = nameParts[i + (renamed ? 2 : 1)] ?? '';
    i += renamed ? 2 : 1;
    files.push({ path, status: STATUS[code] ?? 'modified', ...(counts.get(path) ?? { additions: 0, deletions: 0 }) });
  }
  const truncated = patch.length > MAX_PATCH_CHARS;
  return { files, patch: truncated ? patch.slice(0, MAX_PATCH_CHARS) : patch, truncated };
}

/** Puts the worktree's files back to a checkpoint, removing files made since. */
export async function restoreCheckpoint(root: string, worktree: string, commit: string): Promise<void> {
  const current = await snapshotTree(root, worktree);
  const addedSince = await git(root, ['diff', '--no-ext-diff', '--name-only', '--diff-filter=A', '-z', commit, current]);
  await gitIn(root, worktree, ['checkout', commit, '--', '.']);
  for (const path of addedSince.split('\0').filter((p) => p.length > 0)) {
    rmSync(join(worktree, path), { force: true });
  }
  // The checkout staged the old files; leave the index as the branch has it.
  await gitIn(root, worktree, ['reset', '--quiet']);
}

/** Commits whatever is pending on the task's branch. Returns the new HEAD, or null if nothing changed. */
export async function commitAll(root: string, worktree: string, message: string): Promise<string | null> {
  await gitIn(root, worktree, ['add', '-A']);
  const staged = await gitIn(root, worktree, ['diff', '--no-ext-diff', '--cached', '--name-only']);
  if (staged === '') return null;
  await gitIn(root, worktree, ['commit', '--quiet', '--no-verify', '-m', message]);
  return gitIn(root, worktree, ['rev-parse', 'HEAD']);
}

/** Pushes from the project's own folder: nothing in the task's worktree takes part. */
export async function push(root: string, branch: string): Promise<void> {
  await git(root, ['push', '--quiet', '-u', 'origin', `refs/heads/${branch}:refs/heads/${branch}`]);
}

export async function ghAvailable(): Promise<boolean> {
  try {
    await run('gh', ['--version'], process.cwd());
    return true;
  } catch {
    // Not installed, or not runnable: either way there is no pull request tool.
    return false;
  }
}

export async function openPullRequest(
  root: string,
  pr: { base: string; head: string; title: string; body: string },
): Promise<string> {
  const { stdout } = await run(
    'gh',
    ['pr', 'create', '--base', pr.base, '--head', pr.head, '--title', pr.title, '--body', pr.body],
    root,
  );
  const url = stdout.trim().split('\n').at(-1) ?? '';
  if (!url.startsWith('http')) throw new GitError(`gh did not return a pull request address: ${stdout}`, null, '');
  return url;
}

export async function pullRequestMerged(root: string, url: string): Promise<boolean> {
  const { stdout } = await run('gh', ['pr', 'view', url, '--json', 'state', '--jq', '.state'], root, { timeoutMs: 60_000 });
  return stdout.trim() === 'MERGED';
}

/**
 * Merges the task's branch into the base branch in the project folder itself. Refuses when
 * that folder is on another branch or has uncommitted changes, so the user's work is never
 * touched by surprise.
 */
export async function mergeLocal(root: string, branch: string, base: string, message: string): Promise<void> {
  const info = await repoInfo(root);
  if (info.branch !== base) {
    throw new GitError(`The project folder is on "${info.branch ?? 'no branch'}", not "${base}". Switch to "${base}" first.`, null, '');
  }
  const dirty = await git(root, ['status', '--porcelain', '--untracked-files=no']);
  if (dirty !== '') {
    throw new GitError('The project folder has uncommitted changes. Commit or stash them first.', null, '');
  }
  try {
    await git(root, ['merge', '--no-ff', '--quiet', '-m', message, branch]);
  } catch (error) {
    await run('git', ['merge', '--abort'], root, { allow: [1, 128] });
    throw error;
  }
}

export async function isMergedInto(root: string, branch: string, base: string): Promise<boolean> {
  const { code } = await run('git', ['merge-base', '--is-ancestor', branch, base], root, { allow: [1, 128] });
  return code === 0;
}

export async function deleteRefs(root: string, prefix: string): Promise<void> {
  const refs = await git(root, ['for-each-ref', '--format=%(refname)', prefix]);
  for (const ref of refs.split('\n').filter((r) => r.length > 0)) {
    await git(root, ['update-ref', '-d', ref]);
  }
}
