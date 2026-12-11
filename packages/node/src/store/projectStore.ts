import { projectEventPayloads, type ProjectEventType, type ProjectState } from '@warsha/contracts';
import { applyProjectEvent, emptyProject } from '@warsha/model';
import { EventStore, type StoreOptions, type StoreSpec } from './eventStore.js';

const noop = (): void => undefined;

function spec(projectId: string): StoreSpec<ProjectEventType, ProjectState> {
  return {
    migrations: [
      // Thread history is read by thread, straight from the log.
      `CREATE INDEX events_thread_items ON events (json_extract(payload, '$.threadId'), seq) WHERE type = 'thread.item';`,
    ],
    projectionTables: [],
    // A project's read model lives in memory, folded by the same code clients use.
    projectors: Object.fromEntries(Object.keys(projectEventPayloads).map((type) => [type, noop])) as unknown as StoreSpec<
      ProjectEventType,
      ProjectState
    >['projectors'],
    state: {
      initial: () => emptyProject(projectId),
      apply: applyProjectEvent,
      ignores: ['thread.item'],
    },
  };
}

export type ProjectStore = EventStore<ProjectEventType, ProjectState>;

export function openProjectStore(
  file: string,
  options: StoreOptions & { projectId: string; ownerId: string },
): ProjectStore {
  return new EventStore(file, spec(options.projectId), options);
}
