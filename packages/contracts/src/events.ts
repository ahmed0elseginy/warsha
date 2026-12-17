import { z } from 'zod';
import { projectDomainEvents } from './domain.js';
import { ClientScope } from './scopes.js';

export const Id = z.string().min(1).max(100);
export const ProjectName = z.string().trim().min(1).max(80);
export const DeviceName = z.string().trim().min(1).max(64);
/** A teammate's name, as the owner wrote it in the invite. */
export const PersonName = z.string().trim().min(1).max(60);
/** A raw 32-byte Ed25519 public key, base64url without padding. */
export const PublicKey = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const Timestamp = z.iso.datetime();

export const Stage = z.object({
  key: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  name: z.string().trim().min(1).max(40),
});
export type Stage = z.infer<typeof Stage>;

export const Stages = z
  .array(Stage)
  .min(1)
  .max(20)
  .refine((list) => new Set(list.map((s) => s.key)).size === list.length, {
    message: 'Stage keys must be unique',
  });

/** Plan 3.14: the default line of a new project. */
export const DEFAULT_STAGES: readonly Stage[] = [
  { key: 'planning', name: 'Planning' },
  { key: 'build', name: 'Build' },
  { key: 'test', name: 'Test' },
  { key: 'docs', name: 'Docs' },
  { key: 'review', name: 'Review' },
];

export const ClientKind = z.enum(['device', 'local']);

/** What reaches a paired phone as a push notification, as in Settings → Notifications. */
export const Notifications = z.object({
  question: z.boolean(),
  approval: z.boolean(),
  review: z.boolean(),
  failed: z.boolean(),
  budget: z.boolean(),
  shipped: z.boolean(),
});
export type Notifications = z.infer<typeof Notifications>;
export const DEFAULT_NOTIFICATIONS: Notifications = { question: true, approval: true, review: true, failed: true, budget: true, shipped: false };
export type ClientKind = z.infer<typeof ClientKind>;

/** Stage 11: services agents reach through the node's broker. Templates set the address and how the key is sent. */
export const ServiceTemplate = z.enum(['github', 'linear', 'custom']);
export type ServiceTemplate = z.infer<typeof ServiceTemplate>;
export const ServiceLabel = z.string().trim().min(1).max(60);
export const ServiceUrl = z.string().trim().min(1).max(512);

/**
 * Stage 14: skills, folders of instructions an agent reads when a task needs them. A skill of
 * the owner's is kept in the node's log; one in a project lives in its `.warsha/skills` folder.
 * A grant names a skill by reference: `mine:<id>` or `project:<folder>`.
 */
export const SkillName = z.string().trim().min(1).max(80);
export const SkillDescription = z.string().trim().max(400);
export const SkillBody = z.string().max(20_000).refine((text) => text.trim() !== '', 'Write the instructions.');
export const SkillFolder = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
export const SkillRef = z.union([z.templateLiteral(['mine:', Id]), z.templateLiteral(['project:', SkillFolder])]);
export type SkillRef = z.infer<typeof SkillRef>;

/**
 * Stage 14: tool servers (MCP) that give agents more tools. A local one is a command this
 * computer runs, inside the agent's sandbox when it has one; a remote one is reached through
 * the node, which adds its key.
 */
export const ToolServerKind = z.enum(['local', 'remote']);
export type ToolServerKind = z.infer<typeof ToolServerKind>;
export const ToolServerLabel = z.string().trim().min(1).max(60);
export const ToolServerCommand = z.array(z.string().min(1).max(1024)).max(64);

/** Events stored in the node's own database. */
export const nodeEventPayloads = {
  'project.registered': z.object({ projectId: Id, name: ProjectName, path: z.string().min(1) }),
  'project.ready': z.object({ projectId: Id }),
  'project.renamed': z.object({ projectId: Id, name: ProjectName }),
  'project.archived': z.object({ projectId: Id }),
  'pairing.code_created': z.object({
    codeId: Id,
    codeHash: z.string().min(1),
    scope: ClientScope,
    expiresAt: Timestamp,
    /** Set for an invite, or for a teammate adding a device: the device joins as this person. */
    personId: Id.nullable().optional(),
  }),
  'pairing.failed': z.object({}),
  'client.paired': z.object({
    clientId: Id,
    name: DeviceName,
    publicKey: PublicKey,
    scope: ClientScope,
    kind: ClientKind,
    codeId: Id.nullable(),
    /** The teammate this device belongs to. Absent or null: the owner. */
    personId: Id.nullable().optional(),
  }),
  'client.connected': z.object({ clientId: Id }),
  'client.revoked': z.object({ clientId: Id }),
  /**
   * Teams (stage 14). A person's role is a scope, given to every device of theirs, and they
   * see only the listed projects. Only the owner adds, changes or removes people.
   */
  'person.added': z.object({ personId: Id, name: PersonName, role: ClientScope, projects: z.array(Id).max(200) }),
  'person.changed': z.object({ personId: Id, role: ClientScope, projects: z.array(Id).max(200) }),
  'person.removed': z.object({ personId: Id }),
  /** An invite for them was made: when it ends. The code itself is only in the private event. */
  'person.invited': z.object({ personId: Id, expiresAt: Timestamp }),
  /** Whether phones and browsers on the same network may reach the node. */
  'network.set': z.object({ lan: z.boolean() }),
  'notifications.set': z.object({ notifications: Notifications }),
  /** The relay this node connects out to, so paired devices reach it from anywhere. */
  'relay.set': z.object({ url: z.string().max(2048).nullable() }),
  /** What the relay asks of nodes. Never sent to clients. */
  'relay.secret_set': z.object({ secret: z.string().max(512) }),
  /** Where the browser makers' push service delivers to one device. Never sent to clients. */
  'push.subscribed': z.object({
    clientId: Id,
    endpoint: z.url().max(1024),
    p256dh: z.string().min(1).max(256),
    auth: z.string().min(1).max(64),
  }),
  'push.unsubscribed': z.object({ clientId: Id }),
  /** The key itself is in the sealed store, never in an event. */
  'service.added': z.object({ serviceId: Id, template: ServiceTemplate, label: ServiceLabel, baseUrl: ServiceUrl }),
  'service.edited': z.object({ serviceId: Id, label: ServiceLabel, baseUrl: ServiceUrl }),
  'service.key_set': z.object({ serviceId: Id }),
  'service.removed': z.object({ serviceId: Id }),
  /** Whether one agent of one project may use the service. Every agent starts without. */
  'service.granted': z.object({ serviceId: Id, projectId: Id, agentId: Id, allowed: z.boolean() }),
  /** The last test of the saved key. */
  'service.checked': z.object({ serviceId: Id, ok: z.boolean(), detail: z.string().max(300) }),
  /** One call an agent made through the broker. */
  'service.used': z.object({
    serviceId: Id,
    projectId: Id,
    agentId: Id,
    method: z.string().max(10),
    path: z.string().max(300),
    status: z.number().int().nullable(),
  }),
  /** A remote server's key is in the sealed store, never in an event. */
  'toolserver.added': z.object({ serverId: Id, kind: ToolServerKind, label: ToolServerLabel, command: ToolServerCommand, url: z.string().max(512).nullable() }),
  'toolserver.key_set': z.object({ serverId: Id }),
  'toolserver.removed': z.object({ serverId: Id }),
  'toolserver.granted': z.object({ serverId: Id, projectId: Id, agentId: Id, allowed: z.boolean() }),
  /** The last test: whether it started and answered, and the tools it offered. */
  'toolserver.checked': z.object({ serverId: Id, ok: z.boolean(), detail: z.string().max(300), tools: z.array(z.string().max(128)).max(100) }),
  'skill.added': z.object({ skillId: Id, name: SkillName, description: SkillDescription, body: SkillBody }),
  'skill.edited': z.object({ skillId: Id, name: SkillName, description: SkillDescription, body: SkillBody }),
  'skill.removed': z.object({ skillId: Id }),
  /** Whether one agent of one project gets the skill. Every agent starts without. */
  'skill.granted': z.object({ skill: SkillRef, projectId: Id, agentId: Id, allowed: z.boolean() }),
} as const;

/** Events stored in a project's database. */
export const projectEventPayloads = {
  'project.created': z.object({ projectId: Id, stages: Stages }),
  'project.stages_set': z.object({ projectId: Id, stages: Stages }),
  ...projectDomainEvents,
} as const;

export const eventPayloads = { ...nodeEventPayloads, ...projectEventPayloads } as const;

export type NodeEventType = keyof typeof nodeEventPayloads;
export type ProjectEventType = keyof typeof projectEventPayloads;
export type EventType = keyof typeof eventPayloads;
export type EventPayload<K extends EventType> = z.infer<(typeof eventPayloads)[K]>;

/**
 * Node events that are never sent to clients. Pairing codes are for the person who asked
 * for them, not for every connected client.
 */
export const PRIVATE_NODE_EVENTS = ['pairing.code_created', 'pairing.failed', 'push.subscribed', 'push.unsubscribed', 'relay.secret_set'] as const;
export type PrivateNodeEventType = (typeof PRIVATE_NODE_EVENTS)[number];
export type PublicNodeEventType = Exclude<NodeEventType, PrivateNodeEventType>;

export const Actor = z.object({ kind: z.enum(['client', 'node', 'agent']), id: z.string().min(1) });
export type Actor = z.infer<typeof Actor>;

export interface EventEnvelope<K extends EventType = EventType> {
  /** Position in the store's log. Starts at 1, never reused. */
  seq: number;
  id: string;
  /** Null for events that belong to the node and not to a project. */
  projectId: string | null;
  ownerId: string;
  type: K;
  payload: EventPayload<K>;
  actor: Actor;
  commandId: string | null;
  at: string;
}

export type EventOf<T extends EventType> = { [K in T]: EventEnvelope<K> }[T];
export type AnyEvent = EventOf<EventType>;
export type NodeEvent = EventOf<NodeEventType>;
export type PublicNodeEvent = EventOf<PublicNodeEventType>;
export type ProjectEvent = EventOf<ProjectEventType>;

/** An event as it travels: the payload is checked separately, by type. */
export const WireEvent = z.object({
  seq: z.number().int().positive(),
  id: Id,
  projectId: Id.nullable(),
  ownerId: Id,
  type: z.string().min(1),
  payload: z.unknown(),
  actor: Actor,
  commandId: Id.nullable(),
  at: Timestamp,
});
export type WireEvent = z.infer<typeof WireEvent>;

export function isEventType(type: string): type is EventType {
  return Object.hasOwn(eventPayloads, type);
}

/**
 * Checks an event that crossed a boundary. Returns null when the type is unknown to this
 * build (a newer node), and throws when a known type carries a wrong payload.
 */
export function parseEvent(raw: unknown): AnyEvent | null {
  const wire = WireEvent.parse(raw);
  if (!isEventType(wire.type)) return null;
  const payload = eventPayloads[wire.type].parse(wire.payload);
  return { ...wire, type: wire.type, payload } as AnyEvent;
}
