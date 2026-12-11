import { z } from 'zod';
import { projectDomainEvents } from './domain.js';
import { ClientScope } from './scopes.js';

export const Id = z.string().min(1).max(100);
export const ProjectName = z.string().trim().min(1).max(80);
export const DeviceName = z.string().trim().min(1).max(64);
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
export type ClientKind = z.infer<typeof ClientKind>;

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
  }),
  'pairing.failed': z.object({}),
  'client.paired': z.object({
    clientId: Id,
    name: DeviceName,
    publicKey: PublicKey,
    scope: ClientScope,
    kind: ClientKind,
    codeId: Id.nullable(),
  }),
  'client.connected': z.object({ clientId: Id }),
  'client.revoked': z.object({ clientId: Id }),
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
export const PRIVATE_NODE_EVENTS = ['pairing.code_created', 'pairing.failed'] as const;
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
