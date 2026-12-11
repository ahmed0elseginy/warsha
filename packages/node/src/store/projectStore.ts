import type { ProjectEventType, Stage } from '@warsha/contracts';
import { EventStore, type Db, type StoreOptions, type StoreSpec } from './eventStore.js';

function writeStages(db: Db, projectId: string, ownerId: string, stages: readonly Stage[]): void {
  db.prepare('DELETE FROM stages WHERE project_id = ?').run(projectId);
  const insert = db.prepare('INSERT INTO stages (project_id, owner_id, position, key, name) VALUES (?, ?, ?, ?, ?)');
  stages.forEach((stage, position) => insert.run(projectId, ownerId, position, stage.key, stage.name));
}

const spec: StoreSpec<ProjectEventType> = {
  migrations: [
    `
    CREATE TABLE stages (
      project_id TEXT NOT NULL,
      owner_id   TEXT NOT NULL,
      position   INTEGER NOT NULL,
      key        TEXT NOT NULL,
      name       TEXT NOT NULL,
      PRIMARY KEY (project_id, key)
    ) STRICT;
    `,
  ],
  projectionTables: ['stages'],
  projectors: {
    'project.created': (db, e) => writeStages(db, e.payload.projectId, e.ownerId, e.payload.stages),
    'project.stages_set': (db, e) => writeStages(db, e.payload.projectId, e.ownerId, e.payload.stages),
  },
};

export type ProjectStore = EventStore<ProjectEventType>;

export function openProjectStore(
  file: string,
  options: StoreOptions & { projectId: string; ownerId: string },
): ProjectStore {
  return new EventStore(file, spec, options);
}

export function listStages(db: Db, projectId: string): Stage[] {
  return db
    .prepare('SELECT key, name FROM stages WHERE project_id = ? ORDER BY position')
    .all(projectId) as Stage[];
}
