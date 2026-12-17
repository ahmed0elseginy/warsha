import { copyFileSync, writeFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { backupProject, readBackup, restoreProject } from '../src/backup.js';
import { EngineRegistry } from '../src/engines/registry.js';
import { demoAdapter } from '../src/engines/demo.js';
import { startNode } from '../src/node.js';
import { onCleanup, tempDir } from './helpers.js';
import { makeRepo, openWorkshop } from './workshop.js';

describe('project backup', () => {
  it('backs up a running project and restores it on a node with another owner', async () => {
    const from = await openWorkshop({ staffed: true });
    const task = from.run({ type: 'task.create', payload: { projectId: from.projectId, title: 'Fix the header', start: true } });
    from.run({ type: 'note.add', payload: { projectId: from.projectId, title: 'Prices are in EGP', body: 'Always.' } });
    await from.settled();

    // Taken while the node runs.
    const file = join(tempDir(), 'shop.warsha');
    const info = await backupProject(from.node.core.dataDir, from.projectId, file);
    expect(info).toMatchObject({ format: 'warsha-project-backup', projectId: from.projectId, name: 'Shop', path: from.projectPath });
    expect(readBackup(file)).toEqual(info);
    await expect(backupProject(from.node.core.dataDir, from.projectId, file)).rejects.toThrow(/already exists/);

    // A second node, with its own owner and its own project, stopped for the restore.
    const dataDir = tempDir();
    const other = await openWorkshop({ dataDir });
    expect(other.node.core.ownerId).not.toBe(from.node.core.ownerId);
    expect(() => restoreProject(dataDir, file, { path: from.projectPath })).toThrow(/already running/);
    await other.node.stop();

    const moved = makeRepo();
    const restored = restoreProject(dataDir, file, { path: moved, name: 'Shop again' });
    expect(restored).toMatchObject({ projectId: from.projectId, path: moved, name: 'Shop again' });
    expect(() => restoreProject(dataDir, file, { path: moved })).toThrow(/already has the project/);

    const node = await startNode({ dataDir, port: 0, engines: new EngineRegistry([demoAdapter({ fast: true })]) });
    onCleanup(() => node.stop());
    await node.core.settled(from.projectId);
    const project = node.core.nodeState().projects.find((p) => p.id === from.projectId);
    expect(project).toMatchObject({ name: 'Shop again', path: moved, status: 'ready' });
    const state = node.core.runtime(from.projectId).state;
    expect(state.tasks.map((t) => t.key)).toEqual([task.key]);
    // The task's copy was a folder on the first node. It now points where this node keeps it.
    expect(from.state().tasks[0]?.workspace.path).toBe(join(from.node.core.dataDir, 'worktrees', from.projectId, task.key));
    expect(state.tasks[0]?.workspace.path).toBe(join(dataDir, 'worktrees', from.projectId, task.key));
    expect(state.agents.map((a) => a.name)).toEqual(['Nahl', 'Naml', 'Saluqi', 'Fil']);
    expect(state.notes.map((n) => n.title)).toEqual(['Prices are in EGP']);
  });

  it('refuses a file that is not a backup, and a folder that is missing or taken', async () => {
    const dataDir = tempDir();
    const shop = await openWorkshop({ dataDir });
    const file = join(tempDir(), 'shop.warsha');
    await backupProject(dataDir, shop.projectId, file);
    await shop.node.stop();

    const junk = join(tempDir(), 'junk.warsha');
    writeFileSync(junk, 'not a database');
    expect(() => restoreProject(dataDir, junk, { path: shop.projectPath })).toThrow(/not a Warsha project backup|cannot be read/);
    expect(() => restoreProject(dataDir, file, { path: join(dataDir, 'nowhere') })).toThrow(/does not exist/);
    expect(() => restoreProject(dataDir, file, { path: 'relative/folder' })).toThrow(/full path/);
    // Its own id is still on this node.
    expect(() => restoreProject(dataDir, file, { path: makeRepo() })).toThrow(/already has the project/);
    await expect(backupProject(dataDir, 'no-such-project', join(tempDir(), 'x.warsha'))).rejects.toThrow(/no project/);
  });

  it('refuses a crafted backup: an id that leaves the data folder, a trigger, events of another project', async () => {
    const dataDir = tempDir();
    const shop = await openWorkshop({ dataDir });
    const file = join(tempDir(), 'shop.warsha');
    await backupProject(dataDir, shop.projectId, file);
    await shop.node.stop();
    const target = tempDir();

    const crafted = (name: string, change: (db: Database.Database) => void): string => {
      const copy = join(tempDir(), name);
      copyFileSync(file, copy);
      const db = new Database(copy);
      change(db);
      db.close();
      return copy;
    };
    const badId = crafted('id.warsha', (db) => {
      const info = JSON.parse((db.prepare("SELECT value FROM meta WHERE key = 'warsha_backup'").get() as { value: string }).value) as Record<string, unknown>;
      db.prepare("UPDATE meta SET value = ? WHERE key = 'warsha_backup'").run(JSON.stringify({ ...info, projectId: '../../evil' }));
    });
    expect(() => readBackup(badId)).toThrow(/not a Warsha project backup/);

    const fresh = tempDir();
    const other = await openWorkshop({ dataDir: fresh });
    await other.node.stop();
    const trigger = crafted('trigger.warsha', (db) => db.exec('CREATE TRIGGER t AFTER INSERT ON events BEGIN SELECT 1; END'));
    expect(() => restoreProject(fresh, trigger, { path: target })).toThrow(/triggers or views/);
    const mixed = crafted('mixed.warsha', (db) => db.prepare("UPDATE events SET project_id = 'someone-else' WHERE seq = 1").run());
    expect(() => restoreProject(fresh, mixed, { path: target })).toThrow(/another project/);
    const option = crafted('option.warsha', (db) => {
      const row = db.prepare("SELECT seq, payload FROM events WHERE type = 'task.created' LIMIT 1").get() as { seq: number; payload: string } | undefined;
      const taskId = row ? (JSON.parse(row.payload) as { taskId: string }).taskId : '00000000-0000-4000-8000-000000000000';
      if (!row) {
        db.prepare("INSERT INTO events (id, project_id, owner_id, type, payload, actor_kind, actor_id, at) SELECT 'x1', project_id, owner_id, 'task.created', ?, 'node', 'node', at FROM events WHERE seq = 1")
          .run(JSON.stringify({ taskId, key: 'T-9', title: 'x', description: '', by: { kind: 'human' } }));
      }
      db.prepare("INSERT INTO events (id, project_id, owner_id, type, payload, actor_kind, actor_id, at) SELECT 'x2', project_id, owner_id, 'task.workspace_ready', ?, 'node', 'node', at FROM events WHERE seq = 1")
        .run(JSON.stringify({ taskId, path: '/tmp/x', branch: 'warsha/T-9', baseBranch: '--upload-pack=touch /tmp/pwned', baseCommit: null }));
    });
    expect(() => restoreProject(fresh, option, { path: target })).toThrow(/never have written/);
    // Nothing was left behind by the refusals, so the real backup still goes in.
    expect(restoreProject(fresh, file, { path: target }).projectId).toBe(shop.projectId);
  });
});
