import { execFile } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttps, type Server } from 'node:https';
import { connect, type AddressInfo, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { sep } from 'node:path';
import { promisify } from 'node:util';
import { fromPrivateNetwork } from './lan.js';
import type { NodeTls } from './tls.js';

const run = promisify(execFile);

/** Ports that belong to databases and queues. They are listed, and never forwarded. */
const DATABASE_PORTS = new Set([1433, 1521, 2181, 3306, 5432, 5433, 5672, 5984, 6379, 6380, 7474, 7687, 8086, 9042, 9092, 9200, 9300, 11211, 15672, 26257, 27017, 27018, 28015]);
const DATABASE_NAMES = /^(postgres|postmaster|mysqld|mariadbd|mongod|mongos|redis-server|redis|memcached|clickhouse|cockroach|influxd|neo4j|java.*kafka|elasticsearch|rabbitmq|beam\.smp|cassandra|couchdb)/i;
/** Browsers and coding engines: their ports drive them remotely, so they are never forwarded. */
const CONTROL_NAMES = /^(chrome|chromium|google-chrome|msedge|firefox|headless_shell|chrome_crashpad|claude|codex|code|cursor|agent-browser)/i;
/** Debuggers and notebooks: reaching one is running code on this computer. Never forwarded. */
const DEBUG_PORTS = new Set([4444, 5678, 8888, 9222, 9229, 9230]);
const DEBUG_NAMES = /^(jupyter|ipykernel|debugpy|gdbserver|lldb|dlv|node-inspect)/i;
const DEBUG_FLAGS = /(^|\s)(--inspect(-brk|-wait)?(=\S*)?|--remote-debugging-port(=\S*)?|-m debugpy|--debug-port(=\S*)?|--listen=\S*|jupyter|notebook|ipykernel)(\s|$)/i;
const SESSION_MS = 12 * 60 * 60 * 1000;
const EXCHANGE_MS = 2 * 60 * 1000;
const QUERY_KEY = 'warsha_preview';

export interface OpenPort {
  port: number;
  /** The program listening, when this system says. */
  process: string | null;
  /** Why it is listed but never forwarded. */
  blocked: 'database' | 'control' | 'debugger' | null;
}

interface Found {
  port: number;
  process: string | null;
  /** The folder the program was started in. */
  cwd: string | null;
  /** Its command line, when this system says. */
  command: string | null;
}

// ---- Finding open ports --------------------------------------------------------------------

function hexPort(field: string): number {
  return parseInt(field.split(':')[1] ?? '0', 16);
}

/** Linux: listening sockets of this user, from the kernel's tables, with their program. */
function linuxPorts(): Found[] {
  const uid = process.getuid?.() ?? -1;
  const byInode = new Map<string, number>();
  for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n').slice(1)) {
      const cols = line.trim().split(/\s+/);
      // 0A is LISTEN. Only this user's sockets: other people's services are not ours to show.
      if (cols[3] !== '0A' || Number(cols[7]) !== uid) continue;
      byInode.set(cols[9] ?? '', hexPort(cols[1] ?? ''));
    }
  }
  const owners = new Map<number, { process: string | null; cwd: string | null; command: string | null }>();
  for (const pid of readdirSync('/proc').filter((p) => /^\d+$/.test(p))) {
    let fds: string[];
    try {
      fds = readdirSync(`/proc/${pid}/fd`);
    } catch {
      continue;
    }
    for (const fd of fds) {
      let target: string;
      try {
        target = readlinkSync(`/proc/${pid}/fd/${fd}`);
      } catch {
        continue;
      }
      const inode = /^socket:\[(\d+)\]$/.exec(target)?.[1];
      const port = inode ? byInode.get(inode) : undefined;
      if (port !== undefined && !owners.has(port)) {
        const read = (what: () => string): string | null => {
          try {
            return what();
          } catch {
            // The process ended while we looked.
            return null;
          }
        };
        owners.set(port, { process: read(() => readFileSync(`/proc/${pid}/comm`, 'utf8').trim()), cwd: read(() => readlinkSync(`/proc/${pid}/cwd`)),
          command: read(() => readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ')),
        });
      }
    }
  }
  return [...new Set(byInode.values())].map((port) => ({ port, process: owners.get(port)?.process ?? null, cwd: owners.get(port)?.cwd ?? null, command: owners.get(port)?.command ?? null }));
}

/** macOS: lsof lists this user's listening sockets, and then the folders their programs run in. */
async function lsofPorts(): Promise<Found[]> {
  const { stdout } = await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-a', '-u', String(process.getuid?.() ?? '')], { timeout: 5000 });
  const found = new Map<number, { process: string; pid: string }>();
  for (const line of stdout.split('\n').slice(1)) {
    const cols = line.trim().split(/\s+/);
    const port = Number(/:(\d+)$/.exec(cols[8] ?? '')?.[1]);
    if (port && !found.has(port)) found.set(port, { process: cols[0] ?? '', pid: cols[1] ?? '' });
  }
  const pids = [...new Set([...found.values()].map((f) => f.pid))].filter((p) => /^\d+$/.test(p));
  const cwds = new Map<string, string>();
  if (pids.length > 0) {
    const out = await run('lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')], { timeout: 5000 }).catch(() => ({ stdout: '' }));
    let pid = '';
    for (const line of out.stdout.split('\n')) {
      if (line.startsWith('p')) pid = line.slice(1);
      else if (line.startsWith('n') && pid) cwds.set(pid, line.slice(1));
    }
  }
  return [...found].map(([port, f]) => ({ port, process: f.process || null, cwd: cwds.get(f.pid) ?? null, command: null }));
}

function blockedFor(p: Found): OpenPort['blocked'] {
  const name = p.process ?? '';
  if (DATABASE_PORTS.has(p.port) || DATABASE_NAMES.test(name)) return 'database';
  if (CONTROL_NAMES.test(name)) return 'control';
  if (DEBUG_PORTS.has(p.port) || DEBUG_NAMES.test(name) || DEBUG_FLAGS.test(p.command ?? '')) return 'debugger';
  return null;
}

const inside = (folder: string, roots: readonly string[]): boolean => roots.some((root) => folder === root || folder.startsWith(root.endsWith(sep) ? root : root + sep));

/**
 * Dev servers of the owner's projects: ports this user listens on, started from inside a
 * project folder or a task's folder. Anything else on the computer is not shown at all.
 * Databases, browsers and coding engines are listed and never forwarded. Windows does not
 * say which folder a program runs in, so nothing is listed there yet.
 */
export async function listeningPorts(exclude: readonly number[], roots: readonly string[]): Promise<OpenPort[]> {
  let found: Found[];
  try {
    found = process.platform === 'linux' ? linuxPorts() : process.platform === 'darwin' ? await lsofPorts() : [];
  } catch {
    found = [];
  }
  return found
    .filter((p) => p.port >= 1024 && !exclude.includes(p.port) && p.cwd !== null && inside(p.cwd, roots))
    .map((p) => ({
      port: p.port,
      process: p.process,
      blocked: blockedFor(p),
    }))
    .sort((a, b) => a.port - b.port);
}

// ---- Forwarding one port -------------------------------------------------------------------

interface Forward {
  target: number;
  server: Server;
  port: number;
  /** Cookies browsers hold once they have opened a link, each for the device it was made for. */
  sessions: Map<string, { clientId: string; until: number }>;
  /** One-time keys in links not yet opened, each for one device. */
  exchanges: Map<string, { clientId: string; until: number }>;
  /** WebSockets passed through, with the device each belongs to. The HTTP server forgets
   *  a socket once it is upgraded, so these are ended here. */
  tunnels: Set<{ clientId: string; end: () => void }>;
  expires: number;
}

export const same = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function cookieOf(request: { headers: IncomingHttpHeaders }, name: string): string | null {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return null;
}

/** The request's cookies without ours, so the previewed site never sees them. */
export function withoutOurCookies(header: string | undefined): string | undefined {
  const kept = (header ?? '')
    .split(';')
    .map((p) => p.trim())
    .filter((p) => p && !p.startsWith('__warsha_'));
  return kept.length ? kept.join('; ') : undefined;
}

/** The request's headers as the dev server should see them: its own name, its own cookies. */
export function forwardHeaders(request: { headers: IncomingHttpHeaders }, target: number): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(request.headers)) if (value !== undefined) headers[key] = value;
  // Dev servers expect to be asked for by their own name.
  headers.host = `localhost:${target}`;
  const cookie = withoutOurCookies(request.headers.cookie);
  if (cookie === undefined) delete headers.cookie;
  else headers.cookie = cookie;
  return headers;
}

/**
 * Forwards dev servers on this computer to paired phones on the network. Each forwarded
 * port gets its own HTTPS port, so the previewed site is an origin of its own and cannot
 * read the app's session. A browser gets in only through a link made for a paired device,
 * which it trades once for a cookie. Databases are never forwarded.
 */
export class PortForwards {
  private readonly forwards = new Map<number, Forward>();
  private tls: NodeTls | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  setTls(tls: NodeTls | null): void {
    this.tls = tls;
    for (const forward of this.forwards.values()) if (tls) forward.server.setSecureContext({ key: tls.key, cert: tls.cert });
  }

  /** The ports the forwards themselves listen on, so they are never listed as dev servers. */
  ownPorts(): number[] {
    return [...this.forwards.values()].map((f) => f.port);
  }

  forwarded(target: number): boolean {
    return this.forwards.has(target);
  }

  /** A link that opens `target` once, for the device `clientId`, on the network address `host`. */
  async open(target: OpenPort, clientId: string, host: string): Promise<{ url: string; expiresAt: string }> {
    if (target.blocked) throw new Error('That port is never forwarded.');
    if (!this.tls) throw new Error('Turn on access from the Wi-Fi first.');
    let forward = this.forwards.get(target.port);
    if (!forward || forward.expires < this.now()) {
      if (forward) await this.close(target.port);
      forward = await this.start(target.port, this.tls);
    }
    const key = randomBytes(24).toString('base64url');
    forward.exchanges.set(key, { clientId, until: this.now() + EXCHANGE_MS });
    return { url: `https://${host}:${forward.port}/?${QUERY_KEY}=${key}`, expiresAt: new Date(forward.expires).toISOString() };
  }

  async close(target: number): Promise<void> {
    const forward = this.forwards.get(target);
    if (!forward) return;
    this.forwards.delete(target);
    const closed = new Promise<void>((resolve) => forward.server.close(() => resolve()));
    forward.server.closeAllConnections();
    for (const tunnel of forward.tunnels) tunnel.end();
    await closed;
  }

  async revoke(clientId: string): Promise<void> {
    for (const forward of [...this.forwards.values()]) {
      let held = false;
      for (const [key, session] of forward.sessions) if (session.clientId === clientId) held = forward.sessions.delete(key);
      for (const [key, offer] of forward.exchanges) if (offer.clientId === clientId) forward.exchanges.delete(key);
      if (forward.sessions.size === 0 && forward.exchanges.size === 0) await this.close(forward.target);
      // Drop the revoked device's open requests and sockets. Other devices reconnect with their own cookie.
      else if (held) {
        forward.server.closeAllConnections();
        for (const tunnel of forward.tunnels) if (tunnel.clientId === clientId) tunnel.end();
      }
    }
  }

  async closeAll(): Promise<void> {
    for (const target of [...this.forwards.keys()]) await this.close(target);
  }

  private hostAllowed(request: IncomingMessage, port: number): boolean {
    const addresses = ['127.0.0.1', 'localhost', ...(this.tls?.addresses ?? [])];
    return addresses.some((a) => request.headers.host === `${a}:${port}`) && fromPrivateNetwork(request.socket.remoteAddress);
  }

  private async start(target: number, tls: NodeTls): Promise<Forward> {
    const cookie = `__warsha_${target}`;
    const forward: Forward = {
      target,
      server: createHttps({ key: tls.key, cert: tls.cert, minVersion: 'TLSv1.2' }),
      port: 0,
      sessions: new Map(),
      exchanges: new Map(),
      tunnels: new Set(),
      expires: this.now() + SESSION_MS,
    };

    /** The device a request comes from, if it holds a live cookie for this forward. */
    const admitted = (request: IncomingMessage): string | null => {
      if (forward.expires < this.now() || !this.hostAllowed(request, forward.port)) return null;
      const held = cookieOf(request, cookie);
      if (held === null) return null;
      for (const [key, session] of forward.sessions) if (same(held, key)) return session.until >= this.now() ? session.clientId : null;
      return null;
    };

    forward.server.on('request', (request: IncomingMessage, response: ServerResponse) => {
      try {
        handle(request, response);
      } catch {
        // One bad request must never take the node down with it.
        if (!response.headersSent) response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        response.end('The preview could not pass that request on.\n');
      }
    });

    const handle = (request: IncomingMessage, response: ServerResponse): void => {
      const url = new URL(request.url ?? '/', 'https://preview.invalid');
      const key = url.searchParams.get(QUERY_KEY);
      if (key !== null && this.hostAllowed(request, forward.port)) {
        const offer = forward.exchanges.get(key);
        forward.exchanges.delete(key);
        if (offer !== undefined && offer.until >= this.now()) {
          const session = randomBytes(24).toString('base64url');
          forward.sessions.set(session, { clientId: offer.clientId, until: forward.expires });
          url.searchParams.delete(QUERY_KEY);
          response
            .writeHead(303, {
              'set-cookie': `${cookie}=${session}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.floor(SESSION_MS / 1000)}`,
              location: `${url.pathname}${url.search}`,
              'cache-control': 'no-store',
              'referrer-policy': 'no-referrer',
            })
            .end();
          return;
        }
      }
      if (admitted(request) === null) {
        response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end('This preview is not open for this browser. Open it again from Warsha.\n');
        return;
      }
      const upstream = httpRequest(
        {
          host: '127.0.0.1',
          port: target,
          method: request.method,
          path: request.url,
          headers: forwardHeaders(request, target),
        },
        (reply) => {
          const headers = { ...reply.headers };
          // The app shows the site in a frame. Its own refusal to be framed is dropped here,
          // and only here, for its owner's preview.
          delete headers['x-frame-options'];
          const policy = headers['content-security-policy'];
          if (typeof policy === 'string') headers['content-security-policy'] = policy.replace(/frame-ancestors[^;]*;?/i, '');
          const location = headers.location;
          if (typeof location === 'string') headers.location = location.replace(new RegExp(`^https?://(localhost|127\\.0\\.0\\.1):${target}`), '');
          response.writeHead(reply.statusCode ?? 502, headers);
          reply.pipe(response);
        },
      );
      upstream.on('error', () => {
        if (!response.headersSent) response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
        response.end(`Nothing answers on port ${target} any more.\n`);
      });
      request.pipe(upstream);
    };

    // Live reload and other WebSockets of the dev server.
    forward.server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      socket.on('error', () => socket.destroy());
      const clientId = admitted(request);
      if (clientId === null) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return;
      }
      const tunnel = {
        clientId,
        end: () => {
          socket.destroy();
          upstream.destroy();
        },
      };
      forward.tunnels.add(tunnel);
      socket.on('close', () => forward.tunnels.delete(tunnel));
      const upstream: Socket = connect(target, '127.0.0.1', () => {
        const lines = Object.entries(forwardHeaders(request, target)).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => `${k}: ${x}`) : [`${k}: ${v}`]));
        upstream.write(`${request.method} ${request.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
        if (head.length) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      upstream.on('error', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
    });

    await new Promise<void>((resolve, reject) => {
      forward.server.once('error', reject);
      forward.server.listen(0, '0.0.0.0', () => resolve());
    });
    forward.port = (forward.server.address() as AddressInfo).port;
    this.forwards.set(target, forward);
    return forward;
  }
}
