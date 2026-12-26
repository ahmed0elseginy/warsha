import { z } from 'zod';
import { Receipt, WireCommand } from './commands.js';
import { DeviceName, Id, PublicKey, WireEvent } from './events.js';
import { ClientScope } from './scopes.js';

/** Raised when a message changes in a way an older peer cannot read. */
export const PROTOCOL_VERSION = 1;

export const WS_PATH = '/ws';

export const Topic = z.string().regex(/^(node|health|engines|project:[A-Za-z0-9_-]{1,100}|live:[A-Za-z0-9_-]{1,100}|browser:[A-Za-z0-9_-]{1,100}:[A-Za-z0-9_-]{1,100})$/);
/** `browser:<project>:<agent>` carries pictures of that agent's browser, each as a snapshot. */
export type Topic = 'node' | 'health' | 'engines' | `project:${string}` | `live:${string}` | `browser:${string}:${string}`;

export function projectTopic(projectId: string): Topic {
  return `project:${projectId}`;
}

/** `live:<project>` carries what its agents are writing right now. Nothing on it is stored. */
export function liveTopic(projectId: string): Topic {
  return `live:${projectId}`;
}

/**
 * Words of a reply while it is written: `text` goes at position `from` of what this turn has
 * typed so far, and an empty text from zero means the block is over (it then arrives whole,
 * as a thread item).
 */
export const Typing = z.object({ threadId: z.string().min(1), turnId: z.string().min(1), from: z.number().int().nonnegative(), text: z.string() });
export type Typing = z.infer<typeof Typing>;

export function browserTopic(projectId: string, agentId: string): Topic {
  return `browser:${projectId}:${agentId}`;
}

/** One picture of an agent's browser, or `open: false` while it has none. */
export const BrowserView = z.object({
  open: z.boolean(),
  frame: z.string().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  url: z.string().optional(),
  title: z.string().optional(),
});
export type BrowserView = z.infer<typeof BrowserView>;

/** The bytes a client signs to prove it holds the key it paired with. */
export function authChallenge(nonce: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`warsha-auth-v1:${nonce}`);
}

export const ClientMessage = z.discriminatedUnion('t', [
  z.object({ t: z.literal('pair'), code: z.string().min(1).max(32), publicKey: PublicKey, deviceName: DeviceName }),
  z.object({ t: z.literal('auth'), clientId: Id, signature: z.string().min(1).max(200) }),
  /** Before joining: what an invite offers. Counts as a pairing attempt. */
  z.object({ t: z.literal('peek'), code: z.string().min(1).max(32) }),
  z.object({ t: z.literal('command'), id: Id, command: WireCommand }),
  z.object({
    t: z.literal('subscribe'),
    topic: Topic,
    /** Last event the client applied. Omitted to ask for a fresh snapshot. */
    afterSeq: z.number().int().nonnegative().optional(),
  }),
  z.object({ t: z.literal('unsubscribe'), topic: Topic }),
  z.object({ t: z.literal('query'), id: Id, query: z.object({ type: z.string().min(1), payload: z.unknown() }) }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

export const ErrorCode = z.enum([
  'bad_message',
  'unsupported_protocol',
  'not_authenticated',
  'pairing_failed',
  'unknown_client',
  'revoked',
  'pairing_expired',
  'bad_signature',
  'unknown_topic',
  'internal',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const ServerMessage = z.discriminatedUnion('t', [
  z.object({ t: z.literal('hello'), protocol: z.number().int(), nonce: z.string().min(1) }),
  /** `nodeKey` is the node's identity key, which a client checks when it comes through a relay. */
  z.object({ t: z.literal('paired'), clientId: Id, scope: ClientScope, nodeKey: PublicKey.optional() }),
  z.object({ t: z.literal('ready'), nodeId: Id, clientId: Id, scope: ClientScope, nodeKey: PublicKey.optional() }),
  z.object({ t: z.literal('receipt'), receipt: Receipt }),
  /** The answer to `peek`. `invite` is null for a plain pairing code. */
  z.object({
    t: z.literal('invite'),
    invite: z.object({ person: z.string(), role: ClientScope, projects: z.array(z.string()), node: z.string() }).nullable(),
  }),
  z.object({ t: z.literal('snapshot'), topic: Topic, seq: z.number().int().nonnegative(), state: z.unknown() }),
  z.object({ t: z.literal('event'), topic: Topic, event: WireEvent }),
  z.discriminatedUnion('ok', [
    z.object({ t: z.literal('result'), id: Id, ok: z.literal(true), data: z.unknown() }),
    z.object({ t: z.literal('result'), id: Id, ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) }),
  ]),
  z.object({
    t: z.literal('error'),
    code: ErrorCode,
    message: z.string(),
    /** The node closes the connection after a fatal error, and the client must not retry as is. */
    fatal: z.boolean(),
  }),
]);
export type ServerMessage = z.infer<typeof ServerMessage>;
