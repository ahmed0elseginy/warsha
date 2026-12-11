import {
  HealthState,
  NodeState,
  ProjectState,
  projectTopic,
  type ProjectEvent,
  type PublicNodeEvent,
} from '@warsha/contracts';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { ConnectionStatus, NodeClient } from './connection.js';
import { applyNodeEvent, applyProjectEvent } from './reducers.js';

export interface WarshaState {
  status: ConnectionStatus;
  /** When the picture below was last confirmed by the node. An interface shows this when offline. */
  syncedAt: number | null;
  node: NodeState | null;
  health: HealthState | null;
  projects: Record<string, ProjectState>;
}

export interface WarshaStore {
  store: StoreApi<WarshaState>;
  /** Starts following one project. Returns a function that stops. */
  watchProject: (projectId: string) => () => void;
  /** Stops every subscription this store opened. The client itself stays connected. */
  dispose: () => void;
}

/**
 * The client-side state, fed only by the node: snapshots replace, events update. No
 * interface code writes to it.
 */
export function createWarshaStore(client: NodeClient, now: () => number = Date.now): WarshaStore {
  const store = createStore<WarshaState>(() => ({
    status: client.status,
    syncedAt: null,
    node: null,
    health: null,
    projects: {},
  }));

  const stops = new Set<() => void>();

  stops.add(
    client.onStatus((status) => {
      store.setState(status === 'ready' ? { status, syncedAt: now() } : { status });
    }),
  );

  stops.add(
    client.subscribe('node', {
      onSnapshot: (state) => store.setState({ node: NodeState.parse(state), syncedAt: now() }),
      onEvent: (event) => {
        const { node } = store.getState();
        if (node) store.setState({ node: applyNodeEvent(node, event as PublicNodeEvent), syncedAt: now() });
      },
    }),
  );

  stops.add(
    client.subscribe('health', {
      onSnapshot: (state) => store.setState({ health: HealthState.parse(state), syncedAt: now() }),
      onEvent: () => undefined,
    }),
  );

  function watchProject(projectId: string): () => void {
    const stop = client.subscribe(projectTopic(projectId), {
      onSnapshot: (state) => {
        const project = ProjectState.parse(state);
        store.setState((s) => ({ projects: { ...s.projects, [projectId]: project }, syncedAt: now() }));
      },
      onEvent: (event) => {
        store.setState((s) => {
          const current = s.projects[projectId];
          if (!current) return s;
          return {
            projects: { ...s.projects, [projectId]: applyProjectEvent(current, event as ProjectEvent) },
            syncedAt: now(),
          };
        });
      },
    });
    const stopAndForget = (): void => {
      stop();
      stops.delete(stopAndForget);
      store.setState((s) => {
        const rest = { ...s.projects };
        delete rest[projectId];
        return { projects: rest };
      });
    };
    stops.add(stopAndForget);
    return stopAndForget;
  }

  function dispose(): void {
    for (const stop of [...stops]) stop();
    stops.clear();
  }

  return { store, watchProject, dispose };
}
