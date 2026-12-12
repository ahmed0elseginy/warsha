import { toBase64Url } from './keys.js';

/**
 * An end-to-end encrypted pipe between a client and a node, carried by a relay that only
 * passes bytes along. The client knows the node's identity key from pairing (it is in the
 * QR code), so a relay cannot pose as the node. Each connection agrees on fresh keys, so
 * a key stolen later cannot open traffic recorded earlier. The client proves who it is
 * inside the pipe, with the same signed sign-in as everywhere else.
 *
 *   client -> node   0x01 | client ephemeral P-256 key (65 bytes)
 *   node -> client   0x02 | node ephemeral P-256 key (65) | Ed25519 signature (64)
 *   then each way    AES-256-GCM frames; the nonce is a counter, so a frame dropped,
 *                    repeated or reordered fails to open and ends the connection.
 *
 * Only WebCrypto, so the same code runs in browsers and in Node.
 */

const LABEL = 'warsha-tunnel-v1';
const HELLO = 0x01;
const REPLY = 0x02;
const POINT = 65;
const SIGNATURE = 64;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (text.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** The relay's name for a node: a hash of its identity key, so no one else can claim it. */
export async function relayRoute(nodePublicKey: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', fromBase64Url(nodePublicKey)));
  return toBase64Url(digest.slice(0, 16));
}

/** What the node signs: both ephemeral keys, so a reply cannot be replayed into another handshake. */
const transcript = (clientKey: Uint8Array, nodeKey: Uint8Array) => concat(encoder.encode(LABEL), clientKey, nodeKey);

async function ephemeral(): Promise<{ pair: CryptoKeyPair; raw: Uint8Array<ArrayBuffer> }> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  return { pair, raw: new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)) };
}

async function directionKeys(own: CryptoKeyPair, peerRaw: Uint8Array<ArrayBuffer>, clientRaw: Uint8Array, nodeRaw: Uint8Array) {
  const peer = await crypto.subtle.importKey('raw', peerRaw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, own.privateKey, 256);
  const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  const salt = concat(clientRaw, nodeRaw);
  const key = (info: string) =>
    crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode(`${LABEL} ${info}`) }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  return { toNode: await key('client to node'), toClient: await key('node to client') };
}

/** One side of an established tunnel. Frames must be opened in the order they were sealed. */
export class TunnelCipher {
  private sent = 0n;
  private received = 0n;

  constructor(
    private readonly sendKey: CryptoKey,
    private readonly receiveKey: CryptoKey,
  ) {}

  private static nonce(counter: bigint): Uint8Array<ArrayBuffer> {
    const nonce = new Uint8Array(12);
    new DataView(nonce.buffer).setBigUint64(4, counter);
    return nonce;
  }

  async seal(text: string): Promise<Uint8Array<ArrayBuffer>> {
    const iv = TunnelCipher.nonce(this.sent);
    this.sent += 1n;
    return new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.sendKey, encoder.encode(text)));
  }

  /** Throws when the frame was altered, repeated or is out of order. */
  async open(frame: Uint8Array<ArrayBuffer>): Promise<string> {
    const iv = TunnelCipher.nonce(this.received);
    this.received += 1n;
    return decoder.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, this.receiveKey, frame));
  }
}

/** The client's first frame, and how to finish once the node's reply arrives. */
export async function startClientHandshake(nodePublicKey: string): Promise<{ hello: Uint8Array<ArrayBuffer>; finish(reply: Uint8Array<ArrayBuffer>): Promise<TunnelCipher> }> {
  const own = await ephemeral();
  const identity = await crypto.subtle.importKey('raw', fromBase64Url(nodePublicKey), { name: 'Ed25519' }, false, ['verify']);
  return {
    hello: concat(new Uint8Array([HELLO]), own.raw),
    async finish(reply) {
      if (reply.length !== 1 + POINT + SIGNATURE || reply[0] !== REPLY) throw new Error('The node answered in a way this app does not understand.');
      const nodeRaw = reply.slice(1, 1 + POINT);
      const signature = reply.slice(1 + POINT);
      if (!(await crypto.subtle.verify({ name: 'Ed25519' }, identity, signature, transcript(own.raw, nodeRaw)))) {
        throw new Error('Something answered for this computer without its key. The connection was dropped.');
      }
      const keys = await directionKeys(own.pair, nodeRaw, own.raw, nodeRaw);
      return new TunnelCipher(keys.toNode, keys.toClient);
    },
  };
}

/** The node's side: answers a client's first frame, signed with the node's identity key. */
export async function answerClientHandshake(hello: Uint8Array<ArrayBuffer>, nodePrivateKey: JsonWebKey): Promise<{ reply: Uint8Array<ArrayBuffer>; cipher: TunnelCipher }> {
  if (hello.length !== 1 + POINT || hello[0] !== HELLO) throw new Error('Not a tunnel greeting.');
  const clientRaw = hello.slice(1);
  const own = await ephemeral();
  const identity = await crypto.subtle.importKey('jwk', nodePrivateKey, { name: 'Ed25519' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, identity, transcript(clientRaw, own.raw)));
  const keys = await directionKeys(own.pair, clientRaw, clientRaw, own.raw);
  return { reply: concat(new Uint8Array([REPLY]), own.raw, signature), cipher: new TunnelCipher(keys.toClient, keys.toNode) };
}

/** Where a client reaches a node through a relay. */
export interface RelayTarget {
  /** The relay's address, for example `https://relay.example.org`. */
  relay: string;
  /** The node's identity key, from pairing. */
  nodeKey: string;
}

export async function relaySocketUrl(target: RelayTarget): Promise<string> {
  const base = new URL(target.relay);
  base.protocol = base.protocol === 'http:' ? 'ws:' : 'wss:';
  base.pathname = `/c/${await relayRoute(target.nodeKey)}`;
  base.search = '';
  base.hash = '';
  return base.toString();
}

/**
 * Looks like a browser WebSocket to the connection code, but talks to the node through a
 * relay, encrypted end to end. It is open only once the node has proved its key.
 */
/** How often an encrypted socket sends the relay an empty frame. */
const KEEPALIVE_MS = 20_000;

export class EncryptedSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = EncryptedSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  private ws: WebSocket | null = null;
  private cipher: TunnelCipher | null = null;
  /** Frames are opened one at a time, in order. */
  private chain: Promise<void> = Promise.resolve();
  private sending: Promise<void> = Promise.resolve();
  private keepAlive: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly target: RelayTarget) {
    void this.start();
  }

  private async start(): Promise<void> {
    let handshake: Awaited<ReturnType<typeof startClientHandshake>>;
    let url: string;
    try {
      handshake = await startClientHandshake(this.target.nodeKey);
      url = await relaySocketUrl(this.target);
    } catch (error) {
      this.end(4000, error instanceof Error ? error.message : String(error));
      return;
    }
    if (this.readyState !== EncryptedSocket.CONNECTING) return;
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      ws.send(handshake.hello);
      // An empty frame now and then tells the relay this side is still here, even behind
      // a proxy that swallows pongs. The relay passes it nowhere.
      this.keepAlive = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send(new Uint8Array(0)), KEEPALIVE_MS);
    };
    ws.onmessage = (event: MessageEvent) => {
      const frame = new Uint8Array(event.data as ArrayBuffer);
      if (frame.length === 0) return;
      this.chain = this.chain.then(async () => {
        if (this.readyState === EncryptedSocket.CLOSED) return;
        try {
          if (!this.cipher) {
            this.cipher = await handshake.finish(frame);
            this.readyState = EncryptedSocket.OPEN;
            this.onopen?.();
            return;
          }
          const text = await this.cipher.open(frame);
          this.onmessage?.({ data: text });
        } catch (error) {
          this.onerror?.({ message: error instanceof Error ? error.message : String(error) });
          this.end(4001, error instanceof Error ? error.message : String(error));
        }
      });
    };
    ws.onerror = () => this.onerror?.({ message: 'The relay cannot be reached.' });
    ws.onclose = (event: CloseEvent) => this.end(event.code, event.reason);
  }

  send(text: string): void {
    const cipher = this.cipher;
    const ws = this.ws;
    if (this.readyState !== EncryptedSocket.OPEN || !cipher || !ws) return;
    // Frames leave one after another, in the order of their counters.
    this.sending = this.sending.then(async () => {
      const frame = await cipher.seal(text);
      if (ws.readyState === WebSocket.OPEN) ws.send(frame);
    });
  }

  close(): void {
    this.end(1000, '');
  }

  private end(code: number, reason: string): void {
    if (this.readyState === EncryptedSocket.CLOSED) return;
    this.readyState = EncryptedSocket.CLOSED;
    if (this.keepAlive) clearInterval(this.keepAlive);
    this.keepAlive = null;
    const ws = this.ws;
    this.ws = null;
    if (ws && ws.readyState <= WebSocket.OPEN) ws.close();
    this.onclose?.({ code, reason });
  }
}
