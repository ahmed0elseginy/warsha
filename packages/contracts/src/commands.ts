import { z } from 'zod';
import { projectDomainCommands } from './domain.js';
import { Id, Notifications, PersonName, ProjectName, ServiceLabel, ServiceTemplate, ServiceUrl, SkillBody, SkillDescription, SkillName, SkillRef, Stages, Timestamp, ToolServerKind, ToolServerLabel } from './events.js';

/** A service's key, sent once to the node, which seals it. It is never sent back. */
const ServiceKey = z.string().trim().min(8).max(4096);
import { ClientScope } from './scopes.js';

const Empty = z.object({});

/**
 * Every command a client can send. `target` says which database records it, `scope` is the
 * least client scope that may send it.
 */
export const commandDefs = {
  'project.create': {
    target: 'node',
    scope: 'operate',
    payload: z.object({ name: ProjectName, path: z.string().min(1).max(4096) }),
    result: z.object({ projectId: Id }),
  },
  'project.rename': {
    target: 'node',
    scope: 'operate',
    payload: z.object({ projectId: Id, name: ProjectName }),
    result: Empty,
  },
  'project.archive': {
    target: 'node',
    scope: 'operate',
    payload: z.object({ projectId: Id }),
    result: Empty,
  },
  'project.setStages': {
    target: 'project',
    scope: 'operate',
    payload: z.object({ projectId: Id, stages: Stages }),
    result: Empty,
  },
  'pairing.createCode': {
    target: 'node',
    scope: 'operate',
    payload: z.object({ scope: ClientScope }),
    result: z.object({ code: z.string(), scope: ClientScope, expiresAt: Timestamp }),
  },
  /**
   * Teams: an invite is a one-time code that joins one device as this person. Owner only.
   * `projects` are the projects they see; the rest of the node is hidden from them.
   */
  'person.invite': {
    target: 'node',
    scope: 'operate',
    payload: z.object({ name: PersonName, role: ClientScope, projects: z.array(Id).min(1).max(200) }),
    result: z.object({ personId: Id, code: z.string(), expiresAt: Timestamp }),
  },
  /** A new invite for someone already added: when the first ended, or every device was lost. */
  'person.reinvite': {
    target: 'node',
    scope: 'operate',
    payload: z.object({ personId: Id }),
    result: z.object({ code: z.string(), expiresAt: Timestamp }),
  },
  'person.update': {
    target: 'node',
    scope: 'operate',
    payload: z.object({ personId: Id, role: ClientScope, projects: z.array(Id).min(1).max(200) }),
    result: Empty,
  },
  /** Ends every device of theirs and any open invite. */
  'person.remove': {
    target: 'node',
    scope: 'operate',
    payload: z.object({ personId: Id }),
    result: Empty,
  },
  'client.revoke': {
    target: 'node',
    scope: 'operate',
    payload: z.object({ clientId: Id }),
    result: Empty,
  },
  'network.set': {
    target: 'node',
    scope: 'operate',
    payload: z.object({ lan: z.boolean() }),
    result: Empty,
  },
  /** Connect to a relay, or with `url: null` leave it. The secret is kept when not given. */
  'relay.set': {
    target: 'node',
    scope: 'operate',
    payload: z.object({ url: z.string().max(2048).nullable(), secret: z.string().min(16).max(512).optional() }),
    result: Empty,
  },
  'notifications.set': {
    target: 'node',
    scope: 'operate',
    payload: Notifications.partial(),
    result: Empty,
  },
  /** The device that sends it receives push notifications at this address. */
  'push.subscribe': {
    target: 'node',
    scope: 'answer',
    payload: z.object({ endpoint: z.url().max(1024), p256dh: z.string().min(1).max(256), auth: z.string().min(1).max(64) }),
    result: Empty,
  },
  'push.unsubscribe': {
    target: 'node',
    scope: 'view',
    payload: Empty,
    result: Empty,
  },
  'service.add': {
    target: 'node',
    scope: 'operate',
    payload: z.object({ template: ServiceTemplate, label: ServiceLabel, baseUrl: ServiceUrl, key: ServiceKey }),
    result: z.object({ serviceId: Id }),
  },
  /** A new address needs the key again: a key is sealed for the address it may be sent to. */
  'service.edit': {
    target: 'node',
    scope: 'operate',
    payload: z.object({ serviceId: Id, label: ServiceLabel, baseUrl: ServiceUrl, key: ServiceKey.optional() }),
    result: Empty,
  },
  'service.remove': { target: 'node', scope: 'operate', payload: z.object({ serviceId: Id }), result: Empty },
  'service.grant': {
    target: 'node',
    scope: 'operate',
    payload: z.object({ serviceId: Id, projectId: Id, agentId: Id, allowed: z.boolean() }),
    result: Empty,
  },
  /**
   * A key or token an engine signs in with, sealed on the node and given to the engine only when
   * a turn starts. `value: null` forgets it, and the engine uses its own sign-in again.
   */
  'engine.signin_set': {
    target: 'node',
    scope: 'operate',
    payload: z.object({ engine: Id, value: z.string().trim().min(20).max(4096).nullable() }),
    result: Empty,
  },
  /** Opens a terminal window on the computer that runs the engine's own sign-in. */
  'engine.signin_open': { target: 'node', scope: 'operate', payload: z.object({ engine: Id }), result: Empty },
  /** Looks again at whether each engine is installed and signed in. */
  'engine.check': { target: 'node', scope: 'operate', payload: Empty, result: Empty },
  /** A local server gives its command as one line, split the way a shell would, but never run by one. */
  'toolserver.add': {
    target: 'node',
    scope: 'operate',
    payload: z.object({
      kind: ToolServerKind,
      label: ToolServerLabel,
      command: z.string().trim().max(4096).default(''),
      url: z.string().trim().max(512).default(''),
      key: z.string().trim().min(8).max(4096).optional(),
    }),
    result: z.object({ serverId: Id }),
  },
  'toolserver.remove': { target: 'node', scope: 'operate', payload: z.object({ serverId: Id }), result: Empty },
  'toolserver.grant': {
    target: 'node',
    scope: 'operate',
    payload: z.object({ serverId: Id, projectId: Id, agentId: Id, allowed: z.boolean() }),
    result: Empty,
  },
  'skill.add': {
    target: 'node',
    scope: 'operate',
    payload: z.object({ name: SkillName, description: SkillDescription, body: SkillBody }),
    result: z.object({ skillId: Id }),
  },
  'skill.edit': {
    target: 'node',
    scope: 'operate',
    payload: z.object({ skillId: Id, name: SkillName, description: SkillDescription, body: SkillBody }),
    result: Empty,
  },
  'skill.remove': { target: 'node', scope: 'operate', payload: z.object({ skillId: Id }), result: Empty },
  'skill.grant': {
    target: 'node',
    scope: 'operate',
    payload: z.object({ skill: SkillRef, projectId: Id, agentId: Id, allowed: z.boolean() }),
    result: Empty,
  },
  ...projectDomainCommands,
} as const satisfies Record<
  string,
  { target: 'node' | 'project'; scope: ClientScope; payload: z.ZodType; result: z.ZodType }
>;

export type CommandType = keyof typeof commandDefs;
/** A command as the node sees it, with defaults filled in. */
export type CommandPayload<K extends CommandType> = z.infer<(typeof commandDefs)[K]['payload']>;
/** A command as a client writes it: fields with defaults may be left out. */
export type CommandInput<K extends CommandType = CommandType> = {
  [T in K]: { type: T; payload: z.input<(typeof commandDefs)[T]['payload']> };
}[K];
export type CommandResult<K extends CommandType> = z.infer<(typeof commandDefs)[K]['result']>;
export type Command<K extends CommandType = CommandType> = {
  [T in K]: { type: T; payload: CommandPayload<T> };
}[K];

export const WireCommand = z.object({ type: z.string().min(1), payload: z.unknown() });

export function isCommandType(type: string): type is CommandType {
  return Object.hasOwn(commandDefs, type);
}

export type ParsedCommand =
  | { ok: true; command: Command }
  | { ok: false; code: 'unknown_command' | 'invalid_payload'; message: string };

export function parseCommand(raw: unknown): ParsedCommand {
  const wire = WireCommand.safeParse(raw);
  if (!wire.success) return { ok: false, code: 'invalid_payload', message: z.prettifyError(wire.error) };
  const { type } = wire.data;
  if (!isCommandType(type)) return { ok: false, code: 'unknown_command', message: `Unknown command "${type}"` };
  const payload = commandDefs[type].payload.safeParse(wire.data.payload);
  if (!payload.success) {
    return { ok: false, code: 'invalid_payload', message: z.prettifyError(payload.error) };
  }
  return { ok: true, command: { type, payload: payload.data } as Command };
}

export const CommandError = z.object({ code: z.string().min(1), message: z.string() });
export type CommandError = z.infer<typeof CommandError>;

/**
 * The stored outcome of a command. Sending the same command id again returns this and does
 * not run the command a second time.
 */
export const Receipt = z.discriminatedUnion('status', [
  z.object({ commandId: Id, status: z.literal('accepted'), result: z.unknown() }),
  z.object({ commandId: Id, status: z.literal('rejected'), error: CommandError }),
]);
export type Receipt = z.infer<typeof Receipt>;
