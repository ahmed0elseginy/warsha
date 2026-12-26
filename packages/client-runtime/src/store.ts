import {
  EnginesState,
  HealthState,
  NodeState,
  ProjectState,
  Typing,
  liveTopic,
  projectTopic,
  type ProjectEvent,
  type PublicNodeEvent,
  type ThreadItemRecord,
} from '@warsha/contracts';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { ConnectionStatus, NodeClient } from './connection.js';
import { applyNodeEvent, applyProjectEvent } from './reducers.js';

const MAX_ITEMS_PER_THREAD = 600;

export interface WarshaState {
  status: ConnectionStatus;
  /** When the picture below was last confirmed by the node. An interface shows this when offline. */
  syncedAt: number | null;
  node: NodeState | null;
  health: HealthState | null;
  engines: EnginesState | null;
  projects: Record<string, ProjectState>;
  /** Thread history, by thread id, oldest first. Filled by `loadThread` and by live events. */
  items: Record<string, ThreadItemRecord[]>;
  /** What an agent is writing right now, by thread id, until that part of its reply arrives whole. */
  typing: Record<string, { turnId: string; text: string }>;
}

export interface WarshaStore {
  store: StoreApi<WarshaState>;
  /** Starts following one project. Returns a function that stops. */
  watchProject: (projectId: string) => () => void;
  /** Fetches the stored history of a thread. Live items arrive by themselves afterwards. */
  loadThread: (projectId: string, threadId: string) => Promise<void>;
  /** Stops every subscription this store opened. The client itself stays connected. */
  dispose: () => void;
}

function mergeItems(current: ThreadItemRecord[] | undefined, incoming: ThreadItemRecord[]): ThreadItemRecord[] {
  const bySeq = new Map<number, ThreadItemRecord>();
  for (const record of current ?? []) bySeq.set(record.seq, record);
  for (const record of incoming) bySeq.set(record.seq, record);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq).slice(-MAX_ITEMS_PER_THREAD);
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
    engines: null,
    projects: {},
    items: {},
    typing: {},
  }));

  const stops = new Set<() => void>();

  stops.add(
    client.onStatus((status) => {
      // Out of reach, nobody knows what is being written any more.
      store.setState(status === 'ready' ? { status, syncedAt: now() } : { status, typing: {} });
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

  stops.add(
    client.subscribe('engines', {
      onSnapshot: (state) => store.setState({ engines: EnginesState.parse(state), syncedAt: now() }),
      onEvent: () => undefined,
    }),
  );

  function watchProject(projectId: string): () => void {
    const stop = client.subscribe(projectTopic(projectId), {
      onSnapshot: (state) => {
        const project = ProjectState.parse(state);
        const before = store.getState();
        store.setState((s) => ({ projects: { ...s.projects, [projectId]: project }, syncedAt: now() }));
        // A fresh picture in place of events means some were missed, lines of conversations among
        // them. The conversations already read are read again; lines held twice are merged.
        if (before.projects[projectId]) {
          for (const thread of project.threads) if (before.items[thread.id]) void loadThread(projectId, thread.id).catch(() => undefined);
        }
      },
      onEvent: (raw) => {
        const event = raw as ProjectEvent;
        store.setState((s) => {
          const current = s.projects[projectId];
          if (!current) return s;
          const next: Partial<WarshaState> = {
            projects: { ...s.projects, [projectId]: applyProjectEvent(current, event) },
            syncedAt: now(),
          };
          // The words shown while a reply was written give way to the reply itself.
          const over = event.type === 'turn.ended' || (event.type === 'thread.item' && event.payload.item.kind === 'text') ? event.payload.threadId : null;
          if (over !== null && s.typing[over]) {
            const typing = { ...s.typing };
            delete typing[over];
            next.typing = typing;
          }
          if (event.type === 'thread.item') {
            const { threadId, turnId, item } = event.payload;
            next.items = {
              ...s.items,
              [threadId]: mergeItems(s.items[threadId], [{ seq: event.seq, turnId, at: event.at, item }]),
            };
          }
          return next;
        });
      },
    });
    const stopLive = client.subscribe(liveTopic(projectId), {
      onSnapshot: (state) => {
        const parsed = Typing.safeParse(state);
        if (!parsed.success) return;
        const { threadId, turnId, from, text } = parsed.data;
        store.setState((s) => {
          const held = s.typing[threadId];
          const before = held?.turnId === turnId ? held.text : '';
          // A piece that does not join what is held: wait for the next block instead of guessing.
          if (from > before.length) return s;
          const typing = { ...s.typing };
          const now = before.slice(0, from) + text;
          if (now === '') delete typing[threadId];
          else typing[threadId] = { turnId, text: now };
          return { typing };
        });
      },
      onEvent: () => undefined,
    });
    const stopAndForget = (): void => {
      stop();
      stopLive();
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

  async function loadThread(projectId: string, threadId: string): Promise<void> {
    const { items } = await client.query('thread.items', { projectId, threadId });
    store.setState((s) => ({ items: { ...s.items, [threadId]: mergeItems(s.items[threadId], items) } }));
  }

  function dispose(): void {
    for (const stop of [...stops]) stop();
    stops.clear();
  }

  return { store, watchProject, loadThread, dispose };
}
