import { answerClientHandshake, type TunnelCipher } from '@warsha/client-runtime';
import { WS_PATH } from '@warsha/contracts';
import { createPrivateKey, sign, type JsonWebKey } from 'node:crypto';
import { PassThrough, Writable } from 'node:stream';
import { WebSocket, type RawData } from 'ws';
import type { RelayedReply, RelayedRequest } from './relayPreviews.js';

export type RelayState =
  | { state: 'off' }
  | { state: 'connecting'; reason: string | null }
  | { state: 'connected'; route: string }
  /** The relay turned the node away: a wrong secret, most likely. Retried slowly. */
  | { state: 'refused'; reason: string };

/** A WebSocket message as text, however `ws` handed it over. */
function textOf(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

const REFUSED = 4403;
/** Relayed connections open at once. More are turned away until some end. */
const MAX_STREAMS = 64;
/** A relayed client must finish the encrypted handshake within this. Sign-in has its own limit. */
/**
 * How often an empty frame goes to the relay on each link. The relay counts it as a sign
 * of life and passes it nowhere; a proxy in front of the relay may swallow pongs.
 */
export const KEEPALIVE_MS = 20_000;
const HANDSHAKE_MS = 10_000;
const MAX_DELAY_MS = 60_000;
const REFUSED_DELAY_MS = 5 * 60_000;

/** `https://relay.example` becomes `wss://relay.example/node`. */
export function relaySocket(url: string, path: string): string {
  const base = new URL(url);
  base.protocol = base.protocol === 'http:' ? 'ws:' : 'wss:';
  base.pathname = path;
  base.search = '';
  base.hash = '';
  return base.toString();
}

/** A relay address the owner may set: http(s), no credentials or fragments. */
export function relayUrlProblem(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'That is not a web address.';
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return 'The relay address must start with https://.';
  if (parsed.username || parsed.password) return 'The relay address must not hold a name or password.';
  if (parsed.hash || parsed.search) return 'The relay address must not have a ? or # part.';
  return null;
}

/**
 * The node's link out to a relay. It holds one connection open, proves it owns its
 * identity key, and for each client the relay announces opens a second connection, runs
 * the node's side of the encrypted handshake, and passes what the client says to the
 * node's own local socket. So a client through the relay speaks exactly the protocol it
 * speaks at home, signs in the same way, and is checked the same way.
 */
export class RelayLink {
  private url: string | null = null;
  private secret = '';
  private control: WebSocket | null = null;
  private retry: NodeJS.Timeout | null = null;
  private delay = 1000;
  private readonly streams = new Set<() => void>();
  private current: RelayState = { state: 'off' };
  private readonly listeners = new Set<(state: RelayState) => void>();

  constructor(
    private readonly options: {
      identityKey: JsonWebKey;
      nodeKey: string;
      /** The node's own loopback port, where the relayed clients are handed. */
      apiPort: () => number;
      log: (line: string) => void;
      /** Requests for previews, which the relay passes on in the clear. */
      onHttp?: (request: RelayedRequest, reply: RelayedReply) => void;
      /** Webhook calls, which the relay passes on in the clear and marks apart from previews. */
      onHook?: (request: RelayedRequest, reply: RelayedReply) => void;
    },
  ) {}

  /** The route the relay knows this node by, while connected. */
  route(): string | null {
    return this.current.state === 'connected' ? this.current.route : null;
  }

  status(): RelayState {
    return this.current;
  }

  onChange(listener: (state: RelayState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Connects to this relay, or with `null` leaves it and ends every relayed client. */
  set(url: string | null, secret: string): void {
    if (url === this.url && secret === this.secret) return;
    this.stop();
    this.url = url;
    this.secret = secret;
    this.delay = 1000;
    if (url) this.connect();
    else this.setState({ state: 'off' });
  }

  close(): void {
    this.url = null;
    this.stop();
    this.setState({ state: 'off' });
  }

  private setState(state: RelayState): void {
    this.current = state;
    for (const listener of this.listeners) listener(state);
  }

  private stop(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const control = this.control;
    this.control = null;
    control?.removeAllListeners();
    control?.on('error', () => undefined);
    control?.terminate();
    for (const end of [...this.streams]) end();
  }

  private connect(): void {
    const url = this.url;
    if (!url) return;
    this.setState({ state: 'connecting', reason: this.current.state === 'connecting' ? this.current.reason : null });
    const control = new WebSocket(relaySocket(url, '/node'), { handshakeTimeout: 10_000 });
    this.control = control;
    keepAlive(control);
    let refusedReason: string | null = null;
    control.on('message', (data, isBinary) => {
      if (isBinary || this.control !== control) return;
      let message: { t?: string; nonce?: string; route?: string; stream?: string };
      try {
        message = JSON.parse(textOf(data)) as typeof message;
      } catch {
        return;
      }
      if (message.t === 'challenge' && typeof message.nonce === 'string') {
        const key = createPrivateKey({ key: this.options.identityKey, format: 'jwk' });
        const signature = sign(null, Buffer.from(`warsha-relay-v1:${message.nonce}`), key).toString('base64url');
        control.send(JSON.stringify({ t: 'register', key: this.options.nodeKey, signature, secret: this.secret }));
      } else if (message.t === 'registered' && typeof message.route === 'string') {
        this.delay = 1000;
        this.setState({ state: 'connected', route: message.route });
        this.options.log('Connected to the relay. Paired devices can reach this node from anywhere.');
      } else if (message.t === 'incoming' && typeof message.stream === 'string' && /^[A-Za-z0-9_-]{32}$/.test(message.stream)) {
        this.accept(url, message.stream);
      } else if (message.t === 'http' && typeof message.stream === 'string' && /^[A-Za-z0-9_-]{32}$/.test(message.stream)) {
        this.acceptHttp(url, message.stream, this.options.onHttp);
      } else if (message.t === 'hook' && typeof message.stream === 'string' && /^[A-Za-z0-9_-]{32}$/.test(message.stream)) {
        this.acceptHttp(url, message.stream, this.options.onHook);
      }
    });
    control.on('close', (code, reason) => {
      if (this.control !== control) return;
      this.control = null;
      if (code === REFUSED) refusedReason = reason.toString() || 'The relay turned this node away.';
      if (refusedReason) {
        this.setState({ state: 'refused', reason: refusedReason });
        this.retry = setTimeout(() => this.connect(), REFUSED_DELAY_MS);
        return;
      }
      this.setState({ state: 'connecting', reason: 'The relay cannot be reached.' });
      this.retry = setTimeout(() => this.connect(), this.delay);
      this.delay = Math.min(this.delay * 2, MAX_DELAY_MS);
    });
    control.on('error', () => undefined);
  }

  /**
   * Takes one preview request the relay is holding. Over the stream come the request's
   * head as text, its body as binary frames, and `{"end":true}`; the answer goes back the
   * same way.
   */
  private acceptHttp(url: string, stream: string, onHttp: ((request: RelayedRequest, reply: RelayedReply) => void) | undefined): void {
    if (!onHttp || this.streams.size >= MAX_STREAMS) return;
    const remote = new WebSocket(relaySocket(url, `/accept/${stream}`), { handshakeTimeout: 10_000 });
    const body = new PassThrough();
    let started = false;
    let headSent = false;
    const end = (): void => {
      this.streams.delete(end);
      body.destroy();
      remote.on('error', () => undefined);
      if (remote.readyState === WebSocket.OPEN || remote.readyState === WebSocket.CONNECTING) remote.terminate();
    };
    this.streams.add(end);
    const idle = setTimeout(end, 120_000);
    remote.on('close', () => {
      clearTimeout(idle);
      this.streams.delete(end);
      body.destroy();
    });
    remote.on('error', end);
    const out = new Writable({
      write(chunk: Buffer, _encoding, done) {
        if (remote.readyState === WebSocket.OPEN) remote.send(chunk, { binary: true }, () => done());
        else done();
      },
      final(done) {
        if (remote.readyState === WebSocket.OPEN) remote.send(JSON.stringify({ end: true }), () => remote.close());
        done();
      },
    });
    remote.on('message', (data: RawData, isBinary) => {
      if (isBinary) {
        if (started && !body.writableEnded) body.write(Buffer.isBuffer(data) ? data : Buffer.from(textOf(data)));
        return;
      }
      let message: { method?: unknown; url?: unknown; headers?: unknown; end?: unknown };
      try {
        message = JSON.parse(textOf(data)) as typeof message;
      } catch {
        return end();
      }
      if (message.end === true) {
        body.end();
        return;
      }
      if (started || typeof message.method !== 'string' || typeof message.url !== 'string' || typeof message.headers !== 'object' || message.headers === null) return end();
      started = true;
      try {
        onHttp(
          { method: message.method, url: message.url, headers: message.headers as RelayedRequest['headers'], body },
          {
            head(status, headers) {
              if (headSent || remote.readyState !== WebSocket.OPEN) return;
              headSent = true;
              remote.send(JSON.stringify({ status, headers }));
            },
            body: out,
          },
        );
      } catch {
        end();
      }
    });
  }

  /** Takes one client the relay is holding, and joins it to the node's own socket. */
  private accept(url: string, stream: string): void {
    if (this.streams.size >= MAX_STREAMS) return;
    const remote = new WebSocket(relaySocket(url, `/accept/${stream}`), { handshakeTimeout: 10_000 });
    keepAlive(remote);
    let local: WebSocket | null = null;
    let cipher: TunnelCipher | null = null;
    let inbound: Promise<void> = Promise.resolve();
    let outbound: Promise<void> = Promise.resolve();
    const early: string[] = [];
    let ended = false;
    const end = (): void => {
      if (ended) return;
      ended = true;
      this.streams.delete(end);
      for (const socket of [remote, local]) {
        if (!socket) continue;
        socket.on('error', () => undefined);
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.terminate();
      }
    };
    this.streams.add(end);
    const handshake = setTimeout(() => !cipher && end(), HANDSHAKE_MS);
    remote.on('close', () => clearTimeout(handshake));
    remote.on('error', end);
    remote.on('close', end);
    remote.on('message', (data: RawData, isBinary) => {
      if (!isBinary) return end();
      if (Buffer.isBuffer(data) && data.length === 0) return;
      const frame = new Uint8Array(Buffer.isBuffer(data) ? data : Buffer.concat(data as Buffer[]));
      inbound = inbound.then(async () => {
        if (ended) return;
        try {
          if (!cipher) {
            const answer = await answerClientHandshake(frame, this.options.identityKey);
            cipher = answer.cipher;
            remote.send(answer.reply);
            openLocal();
            return;
          }
          const text = await cipher.open(frame);
          if (local?.readyState === WebSocket.OPEN) local.send(text);
          else early.push(text);
        } catch {
          // Altered, repeated or out of order: nothing more from this connection is trusted.
          end();
        }
      });
    });
    const openLocal = (): void => {
      const socket = new WebSocket(`ws://127.0.0.1:${this.options.apiPort()}${WS_PATH}`);
      local = socket;
      socket.on('open', () => {
        for (const text of early.splice(0)) socket.send(text);
      });
      socket.on('message', (data: RawData) => {
        const text = textOf(data);
        outbound = outbound.then(async () => {
          if (ended || !cipher) return;
          const frame = await cipher.seal(text);
          if (remote.readyState === WebSocket.OPEN) remote.send(frame);
        });
      });
      socket.on('close', end);
      socket.on('error', end);
    };
  }
}

/** Sends an empty frame on a relay link every so often, for as long as it is open. */
function keepAlive(socket: WebSocket): void {
  const timer = setInterval(() => socket.readyState === WebSocket.OPEN && socket.send(Buffer.alloc(0), { binary: true }), KEEPALIVE_MS);
  timer.unref();
  socket.once('close', () => clearInterval(timer));
}
