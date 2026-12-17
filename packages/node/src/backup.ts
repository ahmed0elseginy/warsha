import { copyFileSync, existsSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import Database from 'better-sqlite3';
import { z } from 'zod';
import { acquireLock } from './lock.js';
import { files } from './paths.js';
import { findActiveProjectByPath, getProject, openNodeStore } from './store/nodeStore.js';
import { openProjectStore } from './store/projectStore.js';

/**
 * One project as one file: a copy of its event log, which holds its agents, tasks, threads,
 * notes and triggers, with a note of where it came from. The code stays in the project's own
 * folder and Git; the engines' own session files and the tasks' working copies are not in it.
 */
export const BackupInfo = z.object({
  format: z.literal('warsha-project-backup'),
  version: z.literal(1),
  // The id names a file in the node's data folder, so only the form the node itself makes is accepted.
  projectId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
  name: z.string().min(1),
  path: z.string().min(1),
  createdAt: z.string(),
});
export type BackupInfo = z.infer<typeof BackupInfo>;

const META_KEY = 'warsha_backup';

/**
 * Writes a backup of one project to `file`. Safe while the node runs: SQLite's own backup
 * copies a consistent picture of the log even while it is being written.
 */
export async function backupProject(dataDir: string, projectId: string, file: string, now = new Date()): Promise<BackupInfo> {
  if (existsSync(file)) throw new Error(`${file} already exists. Give a new file name.`);
  const nodeDb = new Database(files.nodeDb(dataDir), { readonly: true, fileMustExist: true });
  let project: { name: string; path: string } | null;
  try {
    project = getProject(nodeDb, projectId);
  } finally {
    nodeDb.close();
  }
  if (!project) throw new Error(`There is no project ${projectId} on this node. "warsha projects" lists them.`);
  const source = files.projectDb(dataDir, projectId);
  if (!existsSync(source)) throw new Error(`The project ${project.name} has no log yet. Start the node once, then try again.`);

  const info: BackupInfo = {
    format: 'warsha-project-backup',
    version: 1,
    projectId,
    name: project.name,
    path: project.path,
    createdAt: now.toISOString(),
  };
  const db = new Database(source, { readonly: true, fileMustExist: true });
  try {
    await db.backup(file);
  } finally {
    db.close();
  }
  const copy = new Database(file);
  try {
    // One file on its own, with no write-ahead log beside it.
    copy.pragma('journal_mode = DELETE');
    copy.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(META_KEY, JSON.stringify(info));
  } finally {
    copy.close();
  }
  return info;
}

/** Reads what a backup file says it holds. Throws when it is not a Warsha project backup. */
export function readBackup(file: string): BackupInfo {
  let db: Database.Database;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
  } catch {
    throw new Error(`${file} cannot be read.`);
  }
  try {
    const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY) as { value: string } | undefined;
    const parsed = row ? BackupInfo.safeParse(JSON.parse(row.value)) : null;
    if (!parsed?.success) throw new Error(`${file} is not a Warsha project backup.`);
    return parsed.data;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith(file)) throw error;
    throw new Error(`${file} is not a Warsha project backup.`, { cause: error });
  } finally {
    db.close();
  }
}

/** Refuses a log that holds more than a Warsha project log does. */
function checkLog(db: Database.Database, projectId: string): void {
  const extra = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('trigger', 'view')").all();
  if (extra.length > 0) throw new Error('The backup holds database triggers or views. A Warsha backup has none.');
  const other = db.prepare('SELECT COUNT(*) AS n FROM events WHERE project_id IS NOT ? ').get(projectId) as { n: number };
  if (other.n > 0) throw new Error('The backup holds events of another project.');
}

const TASK_KEY = /^[A-Za-z0-9]{1,20}-[0-9]{1,9}$/;
const COMMIT = /^[0-9a-f]{40,64}$/;
/** A branch name as Git writes one: no leading dash, no "..", nothing a command line could take for an option. */
const BRANCH = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;
const CHECKPOINT_REF = /^refs\/warsha\/checkpoints\/[A-Za-z0-9]{1,20}-[0-9]{1,9}\/[A-Za-z0-9_-]{1,100}$/;

function refuseGit(): never {
  throw new Error('The backup holds a branch, commit or checkpoint this node would never have written.');
}

/**
 * A task's copy was a folder on the machine the backup came from. Each one is pointed at the
 * place this node keeps that task's copy, or at the project folder when the task had no
 * branch, so no path from the file is ever used as a folder an agent may write.
 */
function pointWorkspacesHere(db: Database.Database, dataDir: string, projectId: string, projectPath: string): void {
  const keys = new Map<string, string>();
  for (const row of db.prepare("SELECT payload FROM events WHERE type = 'task.created'").all() as { payload: string }[]) {
    const payload = JSON.parse(row.payload) as { taskId?: unknown; key?: unknown };
    if (typeof payload.taskId !== 'string' || typeof payload.key !== 'string' || !TASK_KEY.test(payload.key)) {
      throw new Error('The backup holds a task this node cannot read.');
    }
    keys.set(payload.taskId, payload.key);
  }
  const update = db.prepare('UPDATE events SET payload = ? WHERE seq = ?');
  for (const row of db.prepare("SELECT seq, payload FROM events WHERE type = 'task.workspace_ready'").all() as { seq: number; payload: string }[]) {
    const payload = JSON.parse(row.payload) as { taskId?: unknown; branch?: unknown; baseBranch?: unknown; baseCommit?: unknown; path?: unknown };
    const key = typeof payload.taskId === 'string' ? keys.get(payload.taskId) : undefined;
    if (!key) throw new Error('The backup holds a task copy of no known task.');
    // These reach Git as arguments, so each must have the form the node itself gives them.
    if (payload.branch !== null && payload.branch !== `warsha/${key}`) refuseGit();
    if (payload.baseBranch !== null && !(typeof payload.baseBranch === 'string' && BRANCH.test(payload.baseBranch))) refuseGit();
    if (payload.baseCommit !== null && !(typeof payload.baseCommit === 'string' && COMMIT.test(payload.baseCommit))) refuseGit();
    payload.path = payload.branch === null ? projectPath : join(files.worktreesDir(dataDir), projectId, key);
    update.run(JSON.stringify(payload), row.seq);
  }
  const checkpoints = db.prepare("SELECT type, payload FROM events WHERE type IN ('checkpoint.saved', 'checkpoint.restore_requested', 'checkpoint.restored')").all() as { type: string; payload: string }[];
  for (const row of checkpoints) {
    const payload = JSON.parse(row.payload) as { ref?: unknown; commit?: unknown };
    if (typeof payload.ref !== 'string' || !CHECKPOINT_REF.test(payload.ref)) refuseGit();
    if (row.type === 'checkpoint.saved' && !(typeof payload.commit === 'string' && COMMIT.test(payload.commit))) refuseGit();
  }
}

export interface RestoreOptions {
  /** The project's folder on this machine. It may differ from where the backup was made. */
  path: string;
  name?: string;
}

/**
 * Puts a backed-up project on this node, under its own id. The node must be stopped: the
 * project is registered in the node's log, and a running node would not see the new file.
 * The restored log is given to this node's owner, so a backup from another machine works.
 */
export function restoreProject(dataDir: string, file: string, options: RestoreOptions): BackupInfo {
  const info = readBackup(file);
  if (!isAbsolute(options.path)) throw new Error('The project folder must be given as a full path.');
  let path: string;
  try {
    path = realpathSync(options.path);
    if (!statSync(path).isDirectory()) throw new Error('not a folder');
  } catch {
    throw new Error(`${options.path} does not exist or is not a folder.`);
  }

  const release = acquireLock(dataDir);
  try {
    const nodeStore = openNodeStore(files.nodeDb(dataDir), {});
    try {
      const existing = getProject(nodeStore.db, info.projectId);
      if (existing) {
        throw new Error(`This node already has the project "${existing.name}" (${info.projectId}). A backup is restored only once on a node.`);
      }
      const inUse = findActiveProjectByPath(nodeStore.db, path);
      if (inUse) throw new Error(`That folder is already the project "${inUse.name}".`);

      const target = files.projectDb(dataDir, info.projectId);
      const inside = relative(files.projectsDir(dataDir), target);
      if (inside.startsWith('..') || isAbsolute(inside)) throw new Error('The backup names a project id this node cannot use.');
      if (existsSync(target)) throw new Error(`${target} is already there but belongs to no project. Move it away, then try again.`);
      const staging = `${target}.restoring`;
      rmSync(staging, { force: true });
      copyFileSync(file, staging);
      try {
        const db = new Database(staging);
        try {
          db.transaction(() => {
            checkLog(db, info.projectId);
            db.prepare('DELETE FROM meta WHERE key = ?').run(META_KEY);
            // Work the old node had queued, and its record of answered commands, are not this node's to replay.
            db.prepare('DELETE FROM outbox').run();
            db.prepare('DELETE FROM receipts').run();
            pointWorkspacesHere(db, dataDir, info.projectId, path);
            db.prepare("UPDATE meta SET value = ? WHERE key = 'owner_id'").run(nodeStore.ownerId);
            for (const table of ['events', 'receipts', 'outbox']) db.prepare(`UPDATE ${table} SET owner_id = ?`).run(nodeStore.ownerId);
          })();
        } finally {
          db.close();
        }
        // Opened once as the node would, so a log this build cannot read is refused here.
        openProjectStore(staging, { projectId: info.projectId, ownerId: nodeStore.ownerId }).close();
        renameSync(staging, target);
      } catch (error) {
        rmSync(staging, { force: true });
        throw error;
      }

      nodeStore.transact((tx) => {
        tx.append('project.registered', { projectId: info.projectId, name: options.name ?? info.name, path }, { actor: { kind: 'node', id: 'node' } });
        // Marks it ready on the next start. The log already has its first event, so nothing is added to it.
        tx.enqueue('project.init', { projectId: info.projectId });
      });
    } finally {
      nodeStore.close();
    }
  } finally {
    release();
  }
  return { ...info, path, name: options.name ?? info.name };
}
