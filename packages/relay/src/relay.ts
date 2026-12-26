import { relayRoute } from '@warsha/client-runtime';
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer as createHttp, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { isIPv4, isIPv6, type AddressInfo } from 'node:net';
import { extname, join, normalize, sep } from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';

/** Where the built web app lives when the relay runs from this repository. */
export const DEFAULT_WEB_DIR = fileURLToPath(new URL('../../web/dist', import.meta.url));

/** What a node signs to show the relay it holds the key its route is named after. */
export const registerChallenge = (nonce: string): Buffer => Buffer.from(`warsha-relay-v1:${nonce}`);

export const RELAY_CLOSE = {
  /** The node is not connected to this relay now. */
  offline: 4404,
  /** The node did not take the connection in time. */
  noAnswer: 4408,
  /** Too many connections to this node at once. */
  busy: 4429,
  /** A node offered a wrong key or secret. */
  refused: 4403,
  /** The same node connected again; this older link is replaced. */
  replaced: 4409,
} as const;

const MAX_FRAME = 4 * 1024 * 1024;
const ACCEPT_MS = 10_000;
const MAX_STREAMS_PER_NODE = 64;
/** Clients waiting for a node to take them: few, and briefly, so strangers cannot fill the 64. */
const MAX_WAITING_PER_NODE = 16;
/** Connections from one address at once, signed in or not. */
const MAX_PER_ADDRESS = 32;
/** Computers from one address at once, registered or not yet. */
const MAX_NODES_PER_ADDRESS = 16;
/** Before the node joins, a client has only its short greeting to say. */
const MAX_WAITING_FRAMES = 4;
const MAX_WAITING_FRAME = 4096;
const HEARTBEAT_MS = 25_000;
/** A preview's address: `p`, the node's route and the preview's id in hex, then the relay's own name. */
const PREVIEW_HOST = /^p([0-9a-f]{32})[0-9a-f]{16}\./;
const MAX_REQUEST_BODY = 25 * 1024 * 1024;
/** A webhook's address: `w`, the node's route, and the webhook's own id. */
const HOOK_PATH = /^\/w\/([A-Za-z0-9_-]{22})\/[A-Za-z0-9_-]{24}$/;
/** What a webhook may carry; the node refuses more anyway. */
const MAX_HOOK_BODY = 1024 * 1024;

export interface RelayOptions {
  port: number;
  host?: string;
  /** Nodes must present this to use the relay. Clients never need it. */
  secret: string;
  /** The built web app, served to phones that reach the relay. */
  webDir?: string;
  /** Serve HTTPS directly. Without it the relay speaks plain HTTP, for a proxy in front. */
  tls?: { key: string; cert: string };
  /** Behind a proxy on this machine, take the client's address from X-Forwarded-For, as the proxy set it. */
  behindProxy?: boolean;
  /** How often peers are checked for signs of life. Only tests change it. */
  heartbeatMs?: number;
  log?: (line: string) => void;
}

export interface Relay {
  port: number;
  /** Routes of the nodes connected now. */
  routes(): string[];
  close(): Promise<void>;
}

interface NodeLink {
  control: WebSocket;
}

/**
 * The key an address is counted under. One IPv6 network holds countless addresses, so its
 * /64 counts as one, taken from the full form so every spelling of it lands on the same key.
 */
export function addressKey(raw: string): string {
  const address = raw.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (isIPv4(address)) return address;
  if (!isIPv6(address)) return address;
  let text = address;
  // An IPv4 address written at the end: two groups.
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text)?.[1];
  if (tail) {
    const [a, b, c, d] = tail.split('.').map(Number) as [number, number, number, number];
    text = text.slice(0, -tail.length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head = '', rest] = text.split('::');
  const front = head ? head.split(':') : [];
  const back = rest === undefined ? [] : rest ? rest.split(':') : [];
  const groups = rest === undefined ? front : [...front, ...Array<string>(8 - front.length - back.length).fill('0'), ...back];
  const full = groups.map((g) => parseInt(g, 16));
  // An IPv4 client seen through an IPv6 socket is that IPv4 client.
  if (full.slice(0, 5).every((g) => g === 0) && full[5] === 0xffff) return `${full[6]! >> 8}.${full[6]! & 255}.${full[7]! >> 8}.${full[7]! & 255}`;
  return `${full.slice(0, 4).map((g) => g.toString(16)).join(':')}::/64`;
}

interface Waiting {
  route: string;
  /** A client's WebSocket, or a preview request waiting for the node. */
  client: WebSocket | null;
  http?: { request: IncomingMessage; response: ServerResponse; limit: number };
  /** The node took it: it now counts among the node's open connections. */
  opened: () => void;
  frames: RawData[];
  timer: NodeJS.Timeout;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

/** A WebSocket message as text, however `ws` handed it over. */
function textOf(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

/** A frame with nothing in it: a sign of life, never anything to pass on. */
function sizeOf(data: RawData): number {
  return Array.isArray(data) ? data.reduce((sum, part) => sum + part.length, 0) : data.byteLength;
}

function isEmpty(data: RawData): boolean {
  if (Array.isArray(data)) return data.every((part) => part.length === 0);
  return data.byteLength === 0;
}

const digest = (text: string): Buffer => createHash('sha256').update(text).digest();

/**
 * A relay passes bytes between clients and nodes that cannot reach each other directly.
 * Each node keeps one connection out to it; a client asks for a node by its route, and the
 * relay joins the client to a fresh connection from that node. What passes is encrypted
 * end to end between client and node, so the relay sees sizes and timing only.
 *
 * It also serves the web app, so a phone away from home can open it from the relay's
 * address. Whoever runs the relay could change that code; the owner runs it.
 */
export async function startRelay(options: RelayOptions): Promise<Relay> {
  const log = options.log ?? (() => undefined);
  const webDir = options.webDir ?? DEFAULT_WEB_DIR;
  const secret = digest(options.secret);
  const nodes = new Map<string, NodeLink>();
  const waiting = new Map<string, Waiting>();
  // Counted by route and by address, apart from any one link, so a node that reconnects
  // keeps its count and a client waiting for an answer counts as much as one connected.
  const streams = new Map<string, number>();
  const waitingFor = new Map<string, number>();
  const perAddress = new Map<string, number>();
  const nodesPerAddress = new Map<string, number>();
  const bump = (map: Map<string, number>, key: string, by: number) => {
    const next = (map.get(key) ?? 0) + by;
    if (next <= 0) map.delete(key);
    else map.set(key, next);
  };
  const loopback = (address: string | undefined) => address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
  const addressOf = (request: IncomingMessage): string => {
    const peer = request.socket.remoteAddress;
    // The header is trusted only from a proxy on this machine, which wrote its last entry.
    const forwarded = options.behindProxy && loopback(peer) ? String(request.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim() : '';
    return addressKey(forwarded || peer || 'unknown');
  };
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME });

  const server: Server = options.tls ? createHttps({ key: options.tls.key, cert: options.tls.cert, minVersion: 'TLSv1.2' }) : createHttp();
  server.on('request', (request: IncomingMessage, response: ServerResponse) => {
    const preview = PREVIEW_HOST.exec(request.headers.host ?? '');
    const hook = preview ? null : HOOK_PATH.exec((request.url ?? '').split('?')[0] ?? '');
    if (preview) previewRequest(request, response, Buffer.from(preview[1]!, 'hex').toString('base64url'));
    else if (hook) {
      // A service's webhook: passed to the node apart from previews, which checks its signature.
      if (request.method !== 'POST') response.writeHead(405, { 'content-type': 'text/plain; charset=utf-8', allow: 'POST' }).end('Webhooks are sent with POST.\n');
      else previewRequest(request, response, hook[1]!, 'hook');
    } else serveFile(webDir, request, response, Boolean(options.tls));
  });
  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    // From here the socket is ours: a peer that resets it must not end the relay.
    socket.on('error', () => socket.destroy());
    if (PREVIEW_HOST.test(request.headers.host ?? '')) {
      // Live reload and other WebSockets of a previewed site do not pass the relay yet.
      socket.end('HTTP/1.1 501 Not Implemented\r\nConnection: close\r\n\r\n');
      return;
    }
    const path = (request.url ?? '').split('?')[0] ?? '';
    const route = /^\/c\/([A-Za-z0-9_-]{22})$/.exec(path)?.[1];
    const stream = /^\/accept\/([A-Za-z0-9_-]{32})$/.exec(path)?.[1];
    if (path !== '/node' && !route && !stream) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return;
    }
    const address = addressOf(request);
    // Computers are counted apart from phones: a home's phones do not use up its computers' share.
    const counts = route ? perAddress : path === '/node' ? nodesPerAddress : null;
    if (counts && (counts.get(address) ?? 0) >= (route ? MAX_PER_ADDRESS : MAX_NODES_PER_ADDRESS)) {
      socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      watch(ws);
      if (counts) {
        bump(counts, address, 1);
        ws.on('close', () => bump(counts, address, -1));
      }
      if (path === '/node') nodeConnected(ws);
      else if (route) clientConnected(ws, route);
      else if (stream) nodeAccepted(ws, stream);
    });
  });

  // A dead peer is noticed within two heartbeats. Anything a peer sends counts as a sign
  // of life, not only a pong: some proxies (Cloudflare's tunnels among them) never pass a
  // pong back, so peers behind one send an empty frame now and then instead.
  const alive = new WeakMap<WebSocket, boolean>();
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
  }, options.heartbeatMs ?? HEARTBEAT_MS);
  // Sockets come from handleUpgrade, which never emits 'connection', so each is watched here.
  function watch(ws: WebSocket): void {
    alive.set(ws, true);
    // A frame that breaks the protocol (too large, not masked) is an error on the socket. Unheard,
    // it would end the whole relay, for everyone, at any stranger's wish.
    ws.on('error', () => ws.terminate());
    ws.on('pong', () => alive.set(ws, true));
    ws.on('message', () => alive.set(ws, true));
  }

  function nodeConnected(ws: WebSocket): void {
    const nonce = randomBytes(24).toString('base64url');
    let route: string | null = null;
    const refuse = (reason: string) => ws.close(RELAY_CLOSE.refused, reason);
    const timer = setTimeout(() => refuse('No registration arrived in time.'), ACCEPT_MS);
    ws.send(JSON.stringify({ t: 'challenge', nonce }));
    ws.on('message', (data, isBinary) => {
      if (route !== null || isBinary) return;
      void (async () => {
        let message: { t?: unknown; key?: unknown; signature?: unknown; secret?: unknown };
        try {
          message = JSON.parse(textOf(data)) as typeof message;
        } catch {
          return refuse('Not a registration.');
        }
        clearTimeout(timer);
        if (message.t !== 'register' || typeof message.key !== 'string' || typeof message.signature !== 'string' || typeof message.secret !== 'string') {
          return refuse('Not a registration.');
        }
        if (!timingSafeEqual(digest(message.secret), secret)) return refuse('This relay does not know that secret.');
        let good: boolean;
        try {
          const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: message.key }, format: 'jwk' });
          good = verify(null, registerChallenge(nonce), key, Buffer.from(message.signature, 'base64url'));
        } catch {
          good = false;
        }
        if (!good) return refuse('The key did not sign the challenge.');
        route = await relayRoute(message.key);
        const before = nodes.get(route);
        if (before) before.control.close(RELAY_CLOSE.replaced, 'The node connected again.');
        nodes.set(route, { control: ws });
        ws.send(JSON.stringify({ t: 'registered', route }));
        log(`Node ${route} connected.`);
      })();
    });
    ws.on('close', () => {
      clearTimeout(timer);
      if (route !== null && nodes.get(route)?.control === ws) {
        nodes.delete(route);
        log(`Node ${route} left.`);
      }
    });
  }

  function clientConnected(client: WebSocket, route: string): void {
    const node = nodes.get(route);
    if (!node) return client.close(RELAY_CLOSE.offline, 'That computer is not connected to the relay now.');
    if ((streams.get(route) ?? 0) >= MAX_STREAMS_PER_NODE) return client.close(RELAY_CLOSE.busy, 'Too many connections to that computer.');
    if ((waitingFor.get(route) ?? 0) >= MAX_WAITING_PER_NODE) return client.close(RELAY_CLOSE.busy, 'Too many connections waiting for that computer.');
    // Waiting counts apart, until the node takes the client or the wait ends.
    bump(waitingFor, route, 1);
    let counted: 'waiting' | 'open' | null = 'waiting';
    const uncount = () => {
      if (counted === 'waiting') bump(waitingFor, route, -1);
      else if (counted === 'open') bump(streams, route, -1);
      counted = null;
    };
    client.on('close', uncount);
    const stream = randomBytes(24).toString('base64url');
    const entry: Waiting = {
      route,
      client,
      opened: () => {
        if (counted !== 'waiting') return;
        bump(waitingFor, route, -1);
        bump(streams, route, 1);
        counted = 'open';
      },
      frames: [],
      timer: setTimeout(() => {
        waiting.delete(stream);
        client.close(RELAY_CLOSE.noAnswer, 'That computer did not answer.');
      }, ACCEPT_MS),
    };
    waiting.set(stream, entry);
    // What the client says before the node joins is kept, a little of it.
    client.on('message', (data) => {
      if (!waiting.has(stream) || isEmpty(data)) return;
      if (entry.frames.length >= MAX_WAITING_FRAMES || sizeOf(data) > MAX_WAITING_FRAME) client.close(RELAY_CLOSE.busy, 'Too much before the computer answered.');
      else entry.frames.push(data);
    });
    client.on('close', () => {
      if (waiting.delete(stream)) clearTimeout(entry.timer);
    });
    node.control.send(JSON.stringify({ t: 'incoming', stream }));
  }

  /**
   * A request for a preview, passed to the node that owns it over a stream of its own: the
   * head as text, the body as binary frames, then `{"end":true}`, and the answer back the
   * same way. The relay can read it; the node decides who may.
   */
  function previewRequest(request: IncomingMessage, response: ServerResponse, route: string, kind: 'http' | 'hook' = 'http'): void {
    const fail = (status: number, text: string) => {
      if (!response.headersSent) response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      response.end(`${text}\n`);
    };
    const node = nodes.get(route);
    if (!node) return fail(502, 'That computer is not connected to the relay now.');
    const address = addressOf(request);
    if ((perAddress.get(address) ?? 0) >= MAX_PER_ADDRESS) return fail(429, 'Too many requests from your address at once.');
    if ((waitingFor.get(route) ?? 0) >= MAX_WAITING_PER_NODE || (streams.get(route) ?? 0) >= MAX_STREAMS_PER_NODE) return fail(503, 'That computer is busy. Try again in a moment.');
    bump(perAddress, address, 1);
    bump(waitingFor, route, 1);
    let counted: 'waiting' | 'open' | null = 'waiting';
    const uncount = () => {
      if (counted === 'waiting') bump(waitingFor, route, -1);
      else if (counted === 'open') bump(streams, route, -1);
      if (counted !== null) bump(perAddress, address, -1);
      counted = null;
    };
    response.on('close', uncount);
    const stream = randomBytes(24).toString('base64url');
    waiting.set(stream, {
      route,
      client: null,
      http: { request, response, limit: kind === 'hook' ? MAX_HOOK_BODY : MAX_REQUEST_BODY },
      frames: [],
      opened: () => {
        if (counted !== 'waiting') return;
        bump(waitingFor, route, -1);
        bump(streams, route, 1);
        counted = 'open';
      },
      timer: setTimeout(() => {
        waiting.delete(stream);
        fail(504, 'That computer did not answer.');
      }, ACCEPT_MS),
    });
    node.control.send(JSON.stringify({ t: kind, stream }));
  }

  function joinHttp(ws: WebSocket, request: IncomingMessage, response: ServerResponse, limit: number): void {
    const fail = (status: number) => {
      if (!response.headersSent) response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
      response.end();
      if (ws.readyState <= ws.OPEN) ws.close();
    };
    ws.send(JSON.stringify({ method: request.method, url: request.url, headers: request.headers }));
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) return fail(413);
      if (ws.readyState === ws.OPEN) ws.send(chunk, { binary: true });
    });
    request.on('end', () => ws.readyState === ws.OPEN && ws.send(JSON.stringify({ end: true })));
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        if (!response.writableEnded) response.write(Buffer.isBuffer(data) ? data : Buffer.from(textOf(data)));
        return;
      }
      let message: { status?: unknown; headers?: unknown; end?: unknown };
      try {
        message = JSON.parse(textOf(data)) as typeof message;
      } catch {
        return fail(502);
      }
      if (message.end === true) {
        response.end();
        return;
      }
      if (response.headersSent || typeof message.status !== 'number' || typeof message.headers !== 'object' || message.headers === null) return fail(502);
      const headers = { ...(message.headers as Record<string, string | string[]>) };
      // How the body travels between node and relay is the relay's business, not the dev server's.
      for (const hop of ['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection']) delete headers[hop];
      try {
        response.writeHead(message.status, headers);
      } catch {
        fail(502);
      }
    });
    ws.on('close', () => {
      if (!response.writableEnded) fail(502);
    });
    response.on('close', () => ws.readyState <= ws.OPEN && ws.close());
  }

  function nodeAccepted(ws: WebSocket, stream: string): void {
    const entry = waiting.get(stream);
    // The stream id was sent only to the node, over its registered link, so holding it is the proof.
    if (!entry) return ws.close(RELAY_CLOSE.noAnswer, 'No client is waiting there.');
    waiting.delete(stream);
    clearTimeout(entry.timer);
    if (entry.http) {
      entry.opened();
      return joinHttp(ws, entry.http.request, entry.http.response, entry.http.limit);
    }
    const node = nodes.get(entry.route);
    if (!node) {
      entry.client?.close(RELAY_CLOSE.offline, 'That computer left.');
      return ws.close();
    }
    const client = entry.client;
    if (!client) return ws.close();
    entry.opened();
    for (const frame of entry.frames) ws.send(frame, { binary: true });
    entry.frames = [];
    // Empty frames only keep a peer's own hop alive; they go no further.
    client.on('message', (data, isBinary) => !isEmpty(data) && ws.readyState === ws.OPEN && ws.send(data, { binary: isBinary }));
    ws.on('message', (data, isBinary) => !isEmpty(data) && client.readyState === client.OPEN && client.send(data, { binary: isBinary }));
    let ended = false;
    const end = (code?: number, reason?: Buffer) => {
      if (ended) return;
      ended = true;
      const safe = code !== undefined && code >= 1000 && code < 5000 && code !== 1005 && code !== 1006 ? code : 1000;
      for (const side of [client, ws]) if (side.readyState <= side.OPEN) side.close(safe, reason?.toString().slice(0, 120));
    };
    client.on('close', end);
    ws.on('close', end);
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host ?? '0.0.0.0', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  log(`Relay listening on port ${port}.`);

  return {
    port,
    routes: () => [...nodes.keys()],
    async close() {
      clearInterval(heartbeat);
      for (const entry of waiting.values()) clearTimeout(entry.timer);
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * The web app's files. The page may connect only back to this relay. It learns it runs on
 * a relay from `/relay.json`.
 */
function serveFile(webDir: string, request: IncomingMessage, response: ServerResponse, secure: boolean): void {
  const host = request.headers.host ?? '';
  const headers: Record<string, string> = {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-opener-policy': 'same-origin',
    'strict-transport-security': secure ? 'max-age=31536000' : '',
    'content-security-policy': [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "font-src 'self'",
      "img-src 'self' data:",
      // The app asks a preview's address whether it answers before framing it.
      `connect-src 'self' ${secure ? 'wss' : 'ws'}://${host} wss://${host} ${secure ? 'https' : 'http'}://*.${host}`,
      // Previews, each on an address of its own under the relay's name.
      `frame-src ${secure ? 'https' : 'http'}://*.${host}`,
      "manifest-src 'self'",
      "worker-src 'self'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join('; '),
  };
  if (!headers['strict-transport-security']) delete headers['strict-transport-security'];
  const plain = (status: number, text: string): void => {
    response.writeHead(status, { ...headers, 'content-type': 'text/plain; charset=utf-8' }).end(`${text}\n`);
  };
  if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405, 'Method not allowed');
  let path: string;
  try {
    path = decodeURIComponent((request.url ?? '/').split('?')[0] ?? '/');
  } catch {
    return plain(400, 'Bad request');
  }
  if (path === '/relay.json') {
    response.writeHead(200, { ...headers, 'content-type': 'application/json', 'cache-control': 'no-cache' }).end('{"relay":true}\n');
    return;
  }
  if (path === '/') path = '/index.html';
  const file = normalize(join(webDir, path));
  if (!file.startsWith(webDir + sep) || path.includes('\0')) return plain(404, 'Not found');
  if (!existsSync(join(webDir, 'index.html'))) return plain(404, 'The web app has not been built on this relay.');
  if (!existsSync(file) || !statSync(file).isFile()) return plain(404, 'Not found');
  const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
  const cache = path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
  response.writeHead(200, { ...headers, 'content-type': type, 'cache-control': cache, 'content-length': String(statSync(file).size) });
  if (request.method === 'HEAD') return void response.end();
  createReadStream(file)
    .on('error', () => response.destroy())
    .pipe(response);
}
