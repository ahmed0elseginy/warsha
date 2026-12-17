import type { NodeState, PublicNodeEvent } from '@warsha/contracts';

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
            personId: event.payload.personId ?? null,
          },
        ],
        // A device joined with their invite: the invite is used.
        people: state.people.map((p) => (p.id === event.payload.personId ? { ...p, joined: true, inviteExpiresAt: null, lastSeenAt: event.at } : p)),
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
    case 'network.set':
      return { ...state, network: event.payload };
    case 'relay.set':
      return { ...state, relay: event.payload };
    case 'notifications.set':
      return { ...state, notifications: event.payload.notifications };
    case 'service.added':
      return {
        ...state,
        services: [
          ...state.services,
          {
            id: event.payload.serviceId,
            template: event.payload.template,
            label: event.payload.label,
            baseUrl: event.payload.baseUrl,
            createdAt: event.at,
            hasKey: false,
            keySetAt: null,
            lastUsedAt: null,
            check: null,
            grants: [],
          },
        ],
      };
    case 'service.edited':
      return { ...state, services: state.services.map((s) => (s.id === event.payload.serviceId ? { ...s, label: event.payload.label, baseUrl: event.payload.baseUrl } : s)) };
    case 'service.key_set':
      return { ...state, services: state.services.map((s) => (s.id === event.payload.serviceId ? { ...s, hasKey: true, keySetAt: event.at, check: null } : s)) };
    case 'service.removed':
      return { ...state, services: state.services.filter((s) => s.id !== event.payload.serviceId) };
    case 'service.granted': {
      const { serviceId, projectId, agentId, allowed } = event.payload;
      return {
        ...state,
        services: state.services.map((s) => {
          if (s.id !== serviceId) return s;
          const rest = s.grants.filter((g) => g.projectId !== projectId || g.agentId !== agentId);
          return { ...s, grants: allowed ? [...rest, { projectId, agentId }] : rest };
        }),
      };
    }
    case 'service.checked':
      return { ...state, services: state.services.map((s) => (s.id === event.payload.serviceId ? { ...s, check: { ok: event.payload.ok, detail: event.payload.detail, at: event.at } } : s)) };
    case 'service.used':
      return { ...state, services: state.services.map((s) => (s.id === event.payload.serviceId ? { ...s, lastUsedAt: event.at } : s)) };
    case 'toolserver.added': {
      const { serverId, kind, label, command, url } = event.payload;
      const toolServers = [...state.toolServers, { id: serverId, kind, label, command, url, hasKey: false, createdAt: event.at, check: null, grants: [] }];
      return { ...state, toolServers: toolServers.sort((x, y) => x.label.localeCompare(y.label)) };
    }
    case 'toolserver.key_set':
      return { ...state, toolServers: state.toolServers.map((s) => (s.id === event.payload.serverId ? { ...s, hasKey: true, check: null } : s)) };
    case 'toolserver.removed':
      return { ...state, toolServers: state.toolServers.filter((s) => s.id !== event.payload.serverId) };
    case 'toolserver.granted': {
      const { serverId, projectId, agentId, allowed } = event.payload;
      return {
        ...state,
        toolServers: state.toolServers.map((s) => {
          if (s.id !== serverId) return s;
          const rest = s.grants.filter((g) => g.projectId !== projectId || g.agentId !== agentId);
          return { ...s, grants: allowed ? [...rest, { projectId, agentId }] : rest };
        }),
      };
    }
    case 'toolserver.checked': {
      const { serverId, ok, detail, tools } = event.payload;
      return { ...state, toolServers: state.toolServers.map((s) => (s.id === serverId ? { ...s, check: { ok, detail, tools, at: event.at } } : s)) };
    }
    case 'skill.added': {
      const { skillId, name, description, body } = event.payload;
      const skills = [...state.skills, { id: skillId, name, description, body, createdAt: event.at, updatedAt: event.at }];
      return { ...state, skills: skills.sort((x, y) => x.name.localeCompare(y.name)) };
    }
    case 'skill.edited': {
      const { skillId, name, description, body } = event.payload;
      return { ...state, skills: state.skills.map((s) => (s.id === skillId ? { ...s, name, description, body, updatedAt: event.at } : s)) };
    }
    case 'skill.removed':
      return {
        ...state,
        skills: state.skills.filter((s) => s.id !== event.payload.skillId),
        skillGrants: state.skillGrants.filter((g) => g.skill !== `mine:${event.payload.skillId}`),
      };
    case 'skill.granted': {
      const { skill, projectId, agentId, allowed } = event.payload;
      const rest = state.skillGrants.filter((g) => g.skill !== skill || g.projectId !== projectId || g.agentId !== agentId);
      return { ...state, skillGrants: allowed ? [...rest, { skill, projectId, agentId }] : rest };
    }
    case 'person.added': {
      const { personId, name, role, projects } = event.payload;
      return { ...state, people: [...state.people, { id: personId, name, role, projects, addedAt: event.at, inviteExpiresAt: null, joined: false, lastSeenAt: null }] };
    }
    case 'person.invited':
      return { ...state, people: state.people.map((p) => (p.id === event.payload.personId ? { ...p, inviteExpiresAt: event.payload.expiresAt } : p)) };
    case 'person.changed': {
      const { personId, role, projects } = event.payload;
      return {
        ...state,
        people: state.people.map((p) => (p.id === personId ? { ...p, role, projects } : p)),
        clients: state.clients.map((c) => (c.personId === personId ? { ...c, scope: role } : c)),
      };
    }
    case 'person.removed':
      return { ...state, people: state.people.filter((p) => p.id !== event.payload.personId) };
    default:
      event satisfies never;
      return state;
  }
}

export { applyProjectEvent } from '@warsha/model';
