import { copyFileSync, existsSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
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
  projectId: z.string().min(1),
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
      if (existsSync(target)) throw new Error(`${target} is already there but belongs to no project. Move it away, then try again.`);
      const staging = `${target}.restoring`;
      rmSync(staging, { force: true });
      copyFileSync(file, staging);
      try {
        const db = new Database(staging);
        try {
          db.transaction(() => {
            db.prepare('DELETE FROM meta WHERE key = ?').run(META_KEY);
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
