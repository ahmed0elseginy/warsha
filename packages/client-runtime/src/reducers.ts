import type { NodeState, ProjectEvent, ProjectState, PublicNodeEvent } from '@warsha/contracts';

/**
 * Applies one event to the `node` read model. It mirrors the node's own projection; the
 * `never` check makes a new event type a build error here until it is handled.
 */
export function applyNodeEvent(state: NodeState, event: PublicNodeEvent): NodeState {
  switch (event.type) {
    case 'project.registered':
      return {
        ...state,
        projects: [
          ...state.projects,
          {
            id: event.payload.projectId,
            name: event.payload.name,
            path: event.payload.path,
            status: 'initializing',
            createdAt: event.at,
          },
        ],
      };
    case 'project.ready':
      return {
        ...state,
        projects: state.projects.map((p) =>
          p.id === event.payload.projectId && p.status === 'initializing' ? { ...p, status: 'ready' } : p,
        ),
      };
    case 'project.renamed':
      return {
        ...state,
        projects: state.projects.map((p) =>
          p.id === event.payload.projectId ? { ...p, name: event.payload.name } : p,
        ),
      };
    case 'project.archived':
      return {
        ...state,
        projects: state.projects.map((p) => (p.id === event.payload.projectId ? { ...p, status: 'archived' } : p)),
      };
    case 'client.paired':
      return {
        ...state,
        clients: [
          ...state.clients,
          {
            id: event.payload.clientId,
            name: event.payload.name,
            scope: event.payload.scope,
            kind: event.payload.kind,
            pairedAt: event.at,
            lastSeenAt: null,
            revoked: false,
          },
        ],
      };
    case 'client.connected':
      return {
        ...state,
        clients: state.clients.map((c) => (c.id === event.payload.clientId ? { ...c, lastSeenAt: event.at } : c)),
      };
    case 'client.revoked':
      return {
        ...state,
        clients: state.clients.map((c) => (c.id === event.payload.clientId ? { ...c, revoked: true } : c)),
      };
    default:
      event satisfies never;
      return state;
  }
}

export function applyProjectEvent(state: ProjectState, event: ProjectEvent): ProjectState {
  switch (event.type) {
    case 'project.created':
    case 'project.stages_set':
      return { ...state, stages: event.payload.stages };
    default:
      event satisfies never;
      return state;
  }
}
