import { relayRoute } from '@warsha/client-runtime';
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer as createHttp, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttps } from 'node:https';
import type { AddressInfo } from 'node:net';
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
/** Connections from one address at once, signed in or not. */
const MAX_PER_ADDRESS = 32;
const MAX_WAITING_FRAMES = 32;
const HEARTBEAT_MS = 25_000;

export interface RelayOptions {
  port: number;
  host?: string;
  /** Nodes must present this to use the relay. Clients never need it. */
  secret: string;
  /** The built web app, served to phones that reach the relay. */
  webDir?: string;
  /** Serve HTTPS directly. Without it the relay speaks plain HTTP, for a proxy in front. */
  tls?: { key: string; cert: string };
  /** Behind a proxy, take the client's address from X-Forwarded-For, as the proxy set it. */
  behindProxy?: boolean;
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

interface Waiting {
  route: string;
  client: WebSocket;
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
  const perAddress = new Map<string, number>();
  const bump = (map: Map<string, number>, key: string, by: number) => {
    const next = (map.get(key) ?? 0) + by;
    if (next <= 0) map.delete(key);
    else map.set(key, next);
  };
  const addressOf = (request: IncomingMessage): string => {
    const forwarded = options.behindProxy ? String(request.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim() : '';
    return forwarded || request.socket.remoteAddress || 'unknown';
  };
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME });

  const server: Server = options.tls ? createHttps({ key: options.tls.key, cert: options.tls.cert, minVersion: 'TLSv1.2' }) : createHttp();
  server.on('request', (request: IncomingMessage, response: ServerResponse) => serveFile(webDir, request, response, Boolean(options.tls)));
  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = (request.url ?? '').split('?')[0] ?? '';
    const route = /^\/c\/([A-Za-z0-9_-]{22})$/.exec(path)?.[1];
    const stream = /^\/accept\/([A-Za-z0-9_-]{32})$/.exec(path)?.[1];
    if (path !== '/node' && !route && !stream) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return;
    }
    const address = addressOf(request);
    if (route && (perAddress.get(address) ?? 0) >= MAX_PER_ADDRESS) {
      socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      if (path === '/node') nodeConnected(ws);
      else if (route) {
        bump(perAddress, address, 1);
        ws.on('close', () => bump(perAddress, address, -1));
        clientConnected(ws, route);
      } else if (stream) nodeAccepted(ws, stream);
    });
  });

  // A dead peer is noticed within two heartbeats.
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
  }, HEARTBEAT_MS);
  wss.on('connection', (ws: WebSocket) => {
    alive.set(ws, true);
    ws.on('pong', () => alive.set(ws, true));
  });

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
    // Counted from now until the client leaves, whether or not the node ever takes it.
    bump(streams, route, 1);
    client.on('close', () => bump(streams, route, -1));
    const stream = randomBytes(24).toString('base64url');
    const entry: Waiting = {
      route,
      client,
      frames: [],
      timer: setTimeout(() => {
        waiting.delete(stream);
        client.close(RELAY_CLOSE.noAnswer, 'That computer did not answer.');
      }, ACCEPT_MS),
    };
    waiting.set(stream, entry);
    // What the client says before the node joins is kept, a little of it.
    client.on('message', (data) => {
      if (!waiting.has(stream)) return;
      if (entry.frames.length >= MAX_WAITING_FRAMES) client.close(RELAY_CLOSE.busy, 'Too much before the computer answered.');
      else entry.frames.push(data);
    });
    client.on('close', () => {
      if (waiting.delete(stream)) clearTimeout(entry.timer);
    });
    node.control.send(JSON.stringify({ t: 'incoming', stream }));
  }

  function nodeAccepted(ws: WebSocket, stream: string): void {
    const entry = waiting.get(stream);
    // The stream id was sent only to the node, over its registered link, so holding it is the proof.
    if (!entry) return ws.close(RELAY_CLOSE.noAnswer, 'No client is waiting there.');
    waiting.delete(stream);
    clearTimeout(entry.timer);
    const node = nodes.get(entry.route);
    if (!node) {
      entry.client.close(RELAY_CLOSE.offline, 'That computer left.');
      return ws.close();
    }
    const { client } = entry;
    client.removeAllListeners('message');
    for (const frame of entry.frames) ws.send(frame, { binary: true });
    client.on('message', (data, isBinary) => ws.readyState === ws.OPEN && ws.send(data, { binary: isBinary }));
    ws.on('message', (data, isBinary) => client.readyState === client.OPEN && client.send(data, { binary: isBinary }));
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
      `connect-src 'self' ${secure ? 'wss' : 'ws'}://${host} wss://${host}`,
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
