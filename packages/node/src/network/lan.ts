import { createServer as createHttp, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { createServer as createNet, type AddressInfo, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { isPrivateIpv4, type NodeTls } from './tls.js';

/** The first byte of a TLS handshake. Anything else on the port is plain HTTP. */
const TLS_HANDSHAKE = 0x16;
const FIRST_BYTE_MS = 10_000;

export interface LanHandlers {
  /** The app and its WebSocket, over HTTPS. */
  request(request: IncomingMessage, response: ServerResponse): void;
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
  /** Plain HTTP, which only helps a phone trust the node and then sends it to HTTPS. */
  setup(request: IncomingMessage, response: ServerResponse): void;
}

export interface LanServer {
  port: number;
  /** Swaps in a certificate made for new addresses, without dropping anyone. */
  setTls(tls: NodeTls): void;
  close(): Promise<void>;
}

/** Whether a connection comes from this machine or the private network it sits on. */
export function fromPrivateNetwork(remote: string | undefined): boolean {
  const address = (remote ?? '').replace(/^::ffff:/, '');
  return address === '::1' || isPrivateIpv4(address);
}

/**
 * One port on every interface for phones on the same network. It answers HTTPS with the
 * node's own certificate and plain HTTP with the setup page, telling them apart by the
 * first byte. A connection from outside the private ranges is closed before a byte is read.
 */
export async function startLanServer(port: number, tls: NodeTls, handlers: LanHandlers): Promise<LanServer> {
  // A request that throws must never take the node down: it fails alone.
  const guard = <A extends unknown[]>(fn: (...args: A) => void, fail: (...args: A) => void) => (...args: A) => {
    try {
      fn(...args);
    } catch {
      fail(...args);
    }
  };
  const failed = (_req: IncomingMessage, res: ServerResponse): void => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  };
  const https = createHttps({ key: tls.key, cert: tls.cert, minVersion: 'TLSv1.2' }, guard(handlers.request.bind(handlers), failed));
  https.on('upgrade', guard(handlers.upgrade.bind(handlers), (_req: IncomingMessage, socket: Duplex, _head: Buffer) => void socket.destroy()));
  const http = createHttp(guard(handlers.setup.bind(handlers), failed));
  const sockets = new Set<Socket>();

  const raw = createNet({ pauseOnConnect: true }, (socket) => {
    if (!fromPrivateNetwork(socket.remoteAddress)) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    const timer = setTimeout(() => socket.destroy(), FIRST_BYTE_MS);
    socket.once('data', (chunk: Buffer) => {
      clearTimeout(timer);
      socket.pause();
      socket.unshift(chunk);
      (chunk[0] === TLS_HANDSHAKE ? https : http).emit('connection', socket);
      process.nextTick(() => socket.resume());
    });
    socket.resume();
  });

  await new Promise<void>((resolve, reject) => {
    raw.once('error', reject);
    raw.listen(port, '0.0.0.0', () => {
      raw.off('error', reject);
      resolve();
    });
  });

  return {
    port: (raw.address() as AddressInfo).port,
    setTls(next) {
      https.setSecureContext({ key: next.key, cert: next.cert });
    },
    async close() {
      const closed = new Promise<void>((resolve) => raw.close(() => resolve()));
      for (const socket of sockets) socket.destroy();
      https.closeAllConnections();
      http.closeAllConnections();
      await closed;
    },
  };
}
