import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import type { Decide } from './guard.js';

export interface BrowserProxy {
  port: number;
  close(): void;
}

/** The parts of `host:port` or `[v6]:port`, or null. */
function hostPort(text: string, fallback: number): { host: string; port: number } | null {
  const match = /^(?:\[([^\]]+)\]|([^:]+))(?::(\d+))?$/.exec(text);
  if (!match) return null;
  return { host: (match[1] ?? match[2] ?? '').toLowerCase(), port: match[3] ? Number(match[3]) : fallback };
}

const HOP = ['proxy-connection', 'proxy-authorization', 'connection', 'keep-alive', 'transfer-encoding', 'te', 'trailer', 'upgrade'];

/**
 * The only way out of an agent's browser. Chrome sends every connection here, WebSockets
 * and its own lookups of names included; this looks the name up, checks the address, and
 * connects to exactly that address, so nothing can reach what the check refused.
 */
export async function startBrowserProxy(decide: Decide, onRefused: (reason: string) => void): Promise<BrowserProxy> {
  const sockets = new Set<Socket | Duplex>();
  const track = (socket: Socket | Duplex) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
  };

  const refuse = (reason: string) => {
    onRefused(reason);
    return reason;
  };

  // Plain http: the request names the whole address.
  const onRequest = (request: IncomingMessage, response: ServerResponse) => {
    void (async () => {
      let url: URL;
      try {
        url = new URL(request.url ?? '');
      } catch {
        response.writeHead(400).end();
        return;
      }
      if (url.protocol !== 'http:') {
        response.writeHead(400, { 'content-type': 'text/plain' }).end('Only http goes through here.\n');
        return;
      }
      const decision = await decide(url.hostname, Number(url.port || 80));
      if (!decision.ok) {
        response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end(`${refuse(decision.reason)}\n`);
        request.resume();
        return;
      }
      const headers = { ...request.headers };
      for (const name of HOP) delete headers[name];
      const upstream = httpRequest(
        { host: decision.address, port: Number(url.port || 80), method: request.method, path: `${url.pathname}${url.search}`, headers, setHost: false },
        (answer) => {
          const back = { ...answer.headers };
          for (const name of HOP) delete back[name];
          response.writeHead(answer.statusCode ?? 502, back);
          answer.pipe(response);
        },
      );
      upstream.on('error', () => {
        if (!response.headersSent) response.writeHead(502).end();
        else response.destroy();
      });
      request.pipe(upstream);
    })();
  };

  /** A tunnel to an address that passed, for https and for WebSockets. */
  const tunnel = (client: Duplex, address: string, port: number, first: Buffer | string, head: Buffer) => {
    const remote = connect({ host: address, port });
    track(remote);
    remote.on('connect', () => {
      remote.write(first);
      if (head.length) remote.write(head);
      client.pipe(remote);
      remote.pipe(client);
    });
    remote.on('close', () => client.destroy());
    client.on('close', () => remote.destroy());
  };

  const server = createServer(onRequest);
  server.on('connection', track);
  server.on('connect', (request: IncomingMessage, client: Duplex, head: Buffer) => {
    track(client);
    void (async () => {
      const target = hostPort(request.url ?? '', 443);
      const decision = target ? await decide(target.host, target.port) : ({ ok: false, reason: 'That is not an address.' } as const);
      if (!decision.ok || !target) {
        refuse(decision.ok ? 'That is not an address.' : decision.reason);
        client.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
        return;
      }
      // The answer to the browser goes first; then bytes flow both ways untouched.
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      tunnel(client, decision.address, target.port, Buffer.alloc(0), head);
    })();
  });
  // A plain WebSocket asked for by full address.
  server.on('upgrade', (request: IncomingMessage, client: Duplex, head: Buffer) => {
    track(client);
    void (async () => {
      let url: URL | null;
      try {
        url = new URL(request.url ?? '');
      } catch {
        url = null;
      }
      const port = url ? Number(url.port || 80) : 0;
      const decision = url && (url.protocol === 'http:' || url.protocol === 'ws:') ? await decide(url.hostname, port) : ({ ok: false, reason: 'That is not an address.' } as const);
      if (!decision.ok || !url) {
        refuse(decision.ok ? 'That is not an address.' : decision.reason);
        client.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
        return;
      }
      const lines = [`${request.method ?? 'GET'} ${url.pathname}${url.search} HTTP/1.1`];
      for (let i = 0; i < request.rawHeaders.length; i += 2) {
        const name = request.rawHeaders[i]!;
        if (/^proxy-/i.test(name)) continue;
        lines.push(`${name}: ${request.rawHeaders[i + 1]}`);
      }
      tunnel(client, decision.address, port, `${lines.join('\r\n')}\r\n\r\n`, head);
    })();
  });

  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    port: (server.address() as AddressInfo).port,
    close: () => {
      server.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}
