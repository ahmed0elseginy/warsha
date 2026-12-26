import {
  authChallenge,
  parseEvent,
  PROTOCOL_VERSION,
  ServerMessage,
  WS_PATH,
  type AnyEvent,
  type ClientMessage,
  type ClientScope,
  type Command,
  type CommandInput,
  type CommandResult,
  type QueryPayload,
  type QueryResult,
  type QueryType,
  type CommandType,
  type Receipt,
  type Topic,
} from '@warsha/contracts';
import { generateKeyPair, sign, type Identity } from './keys.js';
import { EncryptedSocket, type RelayTarget } from './tunnel.js';

/**
 * offline: no connection, and a retry is scheduled unless `close()` was called.
 * rejected: the node refused this client (revoked, unknown, expired). Retrying will not help.
 */
export type ConnectionStatus = 'offline' | 'connecting' | 'ready' | 'rejected';

/** A node's own address, or a relay that carries an encrypted pipe to it. */
export type NodeAddress = string | RelayTarget;

type Socket = WebSocket | EncryptedSocket;

function openSocket(address: NodeAddress): Socket {
  return typeof address === 'string' ? new WebSocket(address) : new EncryptedSocket(address);
}

export interface NodeClientOptions {
  /** For example `ws://127.0.0.1:4517/ws` (see `nodeUrl`), or a relay and the node's key. */
  url: NodeAddress;
  identity: Identity;
  reconnect?: { minMs?: number; maxMs?: number };
}

export interface TopicHandlers {
  /** A full read model. Replaces whatever the client held for this topic. */
  onSnapshot(state: unknown, seq: number): void;
  onEvent(event: AnyEvent): void;
}

export class CommandRejectedError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'CommandRejectedError';
  }
}

interface Pending {
  message: Extract<ClientMessage, { t: 'command' }>;
  resolve(receipt: Receipt): void;
  reject(error: Error): void;
}

interface PendingQuery {
  resolve(data: unknown): void;
  reject(error: Error): void;
}

interface Subscription {
  lastSeq: number | null;
  handlers: Set<TopicHandlers>;
}

export function nodeUrl(host: string, port: number): string {
  return `ws://${host}:${port}${WS_PATH}`;
}

/**
 * One authenticated connection to a node. It reconnects by itself, sends unanswered
 * commands again with the same id (the node answers from its receipts, so nothing runs
 * twice), and resumes each subscription from the last event it saw.
 */
export class NodeClient {
  status: ConnectionStatus = 'offline';
  /** Why the last connection ended, in the node's words when it gave any. */
  lastError: string | null = null;
  scope: ClientScope | null = null;
  nodeId: string | null = null;

  private ws: Socket | null = null;
  private closedByUser = true;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryDelay: number;
  private readonly minDelay: number;
  private readonly maxDelay: number;
  private readonly pending = new Map<string, Pending>();
  private readonly queries = new Map<string, PendingQuery>();
  private readonly subscriptions = new Map<Topic, Subscription>();
  private readonly statusListeners = new Set<(status: ConnectionStatus) => void>();

  constructor(private readonly options: NodeClientOptions) {
    this.minDelay = options.reconnect?.minMs ?? 250;
    this.maxDelay = options.reconnect?.maxMs ?? 10_000;
    this.retryDelay = this.minDelay;
  }

  connect(): void {
    if (!this.closedByUser) return;
    this.closedByUser = false;
    this.open();
  }

  /** Stops for good. Commands still waiting for a receipt fail. */
  /** Tries again at once when the node was out of reach, instead of waiting out the pause between tries. */
  wake(): void {
    if (this.closedByUser || this.status !== 'offline' || this.ws) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryDelay = this.minDelay;
    this.open();
  }

  close(): void {
    this.closedByUser = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.ws?.close();
    this.ws = null;
    this.failPending(new Error('The connection was closed before the node answered.'));
    this.setStatus('offline');
  }

  onStatus(listener: (status: ConnectionStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  /** Resolves once the node is reachable and has accepted this client. */
  whenReady(): Promise<void> {
    return new Promise((resolve, reject) => {
      const check = (status: ConnectionStatus): boolean => {
        if (status === 'ready') resolve();
        else if (status === 'rejected') reject(new Error(this.lastError ?? 'The node refused this client.'));
        else return false;
        return true;
      };
      if (check(this.status)) return;
      const stop = this.onStatus((status) => {
        if (check(status)) stop();
      });
    });
  }

  /**
   * Sends a command and resolves with its result. Rejects with `CommandRejectedError` when
   * the node says no. While offline the command waits and is sent on reconnect.
   */
  async command<K extends CommandType>(command: CommandInput<K>, id: string = crypto.randomUUID()): Promise<CommandResult<K>> {
    const receipt = await this.send(command as Command, id);
    if (receipt.status === 'rejected') throw new CommandRejectedError(receipt.error.code, receipt.error.message);
    return receipt.result as CommandResult<K>;
  }

  /** Like `command`, but hands back the receipt as the node stored it. */
  send(command: Command, id: string = crypto.randomUUID()): Promise<Receipt> {
    if (this.status === 'rejected') {
      return Promise.reject(new Error(this.lastError ?? 'The node refused this client.'));
    }
    return new Promise((resolve, reject) => {
      const message = { t: 'command', id, command } as const;
      this.pending.set(id, { message, resolve, reject });
      if (this.status === 'ready') this.write(message);
    });
  }

  /**
   * A one-off read, such as a diff. Unlike a command it is not kept across a lost
   * connection: it fails, and the caller asks again.
   */
  query<K extends QueryType>(type: K, payload: QueryPayload<K>): Promise<QueryResult<K>> {
    if (this.status !== 'ready') return Promise.reject(new Error('The node cannot be reached.'));
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      this.queries.set(id, { resolve: resolve, reject });
      this.write({ t: 'query', id, query: { type, payload } });
    });
  }

  subscribe(topic: Topic, handlers: TopicHandlers): () => void {
    let subscription = this.subscriptions.get(topic);
    if (!subscription) {
      subscription = { lastSeq: null, handlers: new Set() };
      this.subscriptions.set(topic, subscription);
      if (this.status === 'ready') this.write({ t: 'subscribe', topic });
    } else if (this.status === 'ready') {
      // A late handler needs the current picture, so ask for a fresh snapshot.
      this.write({ t: 'subscribe', topic });
    }
    subscription.handlers.add(handlers);
    return () => {
      const current = this.subscriptions.get(topic);
      if (!current) return;
      current.handlers.delete(handlers);
      if (current.handlers.size === 0) {
        this.subscriptions.delete(topic);
        if (this.status === 'ready') this.write({ t: 'unsubscribe', topic });
      }
    };
  }

  private open(): void {
    this.setStatus('connecting');
    const ws = openSocket(this.options.url);
    this.ws = ws;
    ws.onmessage = (event: { data: unknown }) => {
      if (this.ws === ws) this.receive(ws, event.data);
    };
    // A refused connection reports an error and, in some runtimes, never a close. Both
    // end here, once.
    const lost = (): void => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.failQueries();
      if (this.closedByUser || this.status === 'rejected') return;
      this.lastError ??= 'The node cannot be reached.';
      this.setStatus('offline');
      this.retryTimer = setTimeout(() => this.open(), this.retryDelay);
      this.retryDelay = Math.min(this.retryDelay * 2, this.maxDelay);
    };
    ws.onclose = lost;
    ws.onerror = () => {
      lost();
      // Closing a socket that never opened throws in some runtimes; there is nothing to close then.
      if (ws.readyState === WebSocket.OPEN) ws.close();
    };
  }

  private receive(ws: Socket, data: unknown): void {
    let message: ServerMessage;
    try {
      message = ServerMessage.parse(JSON.parse(String(data)));
    } catch {
      this.refuse(ws, 'The node sent a message this client cannot read.');
      return;
    }
    switch (message.t) {
      case 'hello':
        if (message.protocol !== PROTOCOL_VERSION) {
          this.refuse(ws, `The node speaks protocol ${message.protocol}; this client speaks ${PROTOCOL_VERSION}.`);
          return;
        }
        sign(this.options.identity.privateKey, authChallenge(message.nonce)).then(
          (signature) => {
            if (this.ws === ws) this.write({ t: 'auth', clientId: this.options.identity.clientId, signature });
          },
          (error: unknown) => this.refuse(ws, `This device could not sign in: ${String(error)}`),
        );
        return;
      case 'ready':
        this.scope = message.scope;
        this.nodeId = message.nodeId;
        this.lastError = null;
        this.retryDelay = this.minDelay;
        this.setStatus('ready');
        for (const { message: command } of this.pending.values()) this.write(command);
        for (const [topic, subscription] of this.subscriptions) {
          this.write(
            subscription.lastSeq === null
              ? { t: 'subscribe', topic }
              : { t: 'subscribe', topic, afterSeq: subscription.lastSeq },
          );
        }
        return;
      case 'receipt': {
        const pending = this.pending.get(message.receipt.commandId);
        if (!pending) return;
        this.pending.delete(message.receipt.commandId);
        pending.resolve(message.receipt);
        return;
      }
      case 'snapshot': {
        const subscription = this.subscriptions.get(message.topic as Topic);
        if (!subscription) return;
        subscription.lastSeq = message.seq;
        for (const handlers of subscription.handlers) handlers.onSnapshot(message.state, message.seq);
        return;
      }
      case 'event': {
        const topic = message.topic as Topic;
        const subscription = this.subscriptions.get(topic);
        if (!subscription) return;
        let event: AnyEvent | null;
        try {
          event = parseEvent(message.event);
        } catch {
          event = null;
        }
        if (event === null) {
          // An event this build does not understand: the read model here can no longer be
          // trusted, so replace it with a snapshot instead of guessing.
          this.write({ t: 'subscribe', topic });
          return;
        }
        if (subscription.lastSeq !== null && event.seq <= subscription.lastSeq) return;
        subscription.lastSeq = event.seq;
        for (const handlers of subscription.handlers) handlers.onEvent(event);
        return;
      }
      case 'error':
        if (message.fatal) this.refuse(ws, message.message);
        else this.lastError = message.message;
        return;
      case 'result': {
        const query = this.queries.get(message.id);
        if (!query) return;
        this.queries.delete(message.id);
        if (message.ok) query.resolve(message.data);
        else query.reject(new Error(message.error.message));
        return;
      }
      case 'paired':
      case 'invite':
        return;
      default:
        message satisfies never;
    }
  }

  private refuse(ws: Socket, reason: string): void {
    this.lastError = reason;
    this.setStatus('rejected');
    this.failPending(new Error(reason));
    ws.close();
  }

  private failQueries(): void {
    const waiting = [...this.queries.values()];
    this.queries.clear();
    for (const query of waiting) query.reject(new Error('The connection was lost before the node answered.'));
  }

  private failPending(error: Error): void {
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const pending of waiting) pending.reject(error);
  }

  private write(message: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  private setStatus(status: ConnectionStatus): void {
    if (this.status === status) return;
    this.status = status;
    for (const listener of this.statusListeners) listener(status);
  }
}

export interface PairOptions {
  url: NodeAddress;
  /** The one-time code the node showed. */
  code: string;
  deviceName: string;
  timeoutMs?: number;
}

/**
 * Pairs this device with a node. A new key pair is made here; only the public half is
 * sent. The returned identity is what `NodeClient` needs, and must be kept by the caller.
 */
export async function pairWithNode(options: PairOptions): Promise<Identity & { scope: ClientScope; nodeKey: string | null }> {
  const keys = await generateKeyPair();
  return new Promise((resolve, reject) => {
    const ws = openSocket(options.url);
    let settled = false;
    const finish = (action: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.close();
      action();
    };
    const timer = setTimeout(
      () => finish(() => reject(new Error('The node did not answer in time.'))),
      options.timeoutMs ?? 15_000,
    );
    ws.onmessage = (event: { data: unknown }) => {
      let message: ServerMessage;
      try {
        message = ServerMessage.parse(JSON.parse(String(event.data)));
      } catch {
        finish(() => reject(new Error('The node sent a message this client cannot read.')));
        return;
      }
      if (message.t === 'hello') {
        if (message.protocol !== PROTOCOL_VERSION) {
          finish(() => reject(new Error(`The node speaks protocol ${message.protocol}.`)));
          return;
        }
        const request: ClientMessage = {
          t: 'pair',
          code: options.code,
          publicKey: keys.publicKey,
          deviceName: options.deviceName,
        };
        ws.send(JSON.stringify(request));
      } else if (message.t === 'paired') {
        const { clientId, scope } = message;
        finish(() => resolve({ clientId, scope, nodeKey: message.nodeKey ?? null, ...keys }));
      } else if (message.t === 'error') {
        finish(() => reject(new Error(message.message)));
      }
    };
    ws.onclose = () => finish(() => reject(new Error('The node closed the connection before pairing finished.')));
    ws.onerror = () => finish(() => reject(new Error('The node cannot be reached.')));
  });
}

export interface InviteInfo {
  /** The name the owner gave this person. */
  person: string;
  role: ClientScope;
  /** Names of the projects they will see. */
  projects: string[];
  /** The computer's name. */
  node: string;
}

/**
 * What an invite offers, asked before joining so the page can say who joins and to what.
 * Null for a plain pairing code. A wrong code counts against the node's pairing limit.
 */
export async function peekInvite(options: { url: NodeAddress; code: string; timeoutMs?: number }): Promise<InviteInfo | null> {
  return new Promise((resolve, reject) => {
    const ws = openSocket(options.url);
    let settled = false;
    const finish = (action: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.close();
      action();
    };
    const timer = setTimeout(() => finish(() => reject(new Error('The node did not answer in time.'))), options.timeoutMs ?? 15_000);
    ws.onmessage = (event: { data: unknown }) => {
      let message: ServerMessage;
      try {
        message = ServerMessage.parse(JSON.parse(String(event.data)));
      } catch {
        finish(() => reject(new Error('The node sent a message this client cannot read.')));
        return;
      }
      if (message.t === 'hello') {
        if (message.protocol !== PROTOCOL_VERSION) {
          finish(() => reject(new Error(`The node speaks protocol ${message.protocol}.`)));
          return;
        }
        ws.send(JSON.stringify({ t: 'peek', code: options.code } satisfies ClientMessage));
      } else if (message.t === 'invite') {
        finish(() => resolve(message.invite));
      } else if (message.t === 'error') {
        finish(() => reject(new Error(message.message)));
      }
    };
    ws.onclose = () => finish(() => reject(new Error('The node closed the connection.')));
    ws.onerror = () => finish(() => reject(new Error('The node cannot be reached.')));
  });
}
