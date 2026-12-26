import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import {
  ClientMessage,
  parseCommand,
  PROTOCOL_VERSION,
  WS_PATH,
  type ErrorCode,
  type ServerMessage,
  type Topic,
} from '@warsha/contracts';
import { WebSocketServer, type WebSocket } from 'ws';
import { newNonce } from './auth.js';
import type { AuthedClient, NodeCore, Sink } from './core.js';
import { errorMessage } from './health.js';
import { handleToolRequest, TOOL_PATH } from './toolServer.js';
import { forwardToRemote } from './toolServers.js';

const TOOL_SERVER_PATH = new RegExp(`^${TOOL_PATH}/servers/([0-9a-f-]{36})$`);
import { startLanServer, type LanServer } from './network/lan.js';
import { serveSetup, TRUST_PROBE, TRUST_PROBE_PATH } from './network/setup.js';
import type { NodeTls } from './network/tls.js';
import { PREVIEW_PREFIX } from './previews.js';
import { LOCAL_PROOF_PATH, NONCE, proofFor } from './localProof.js';
import { DEFAULT_WEB_DIR, serveWebFile } from './webFiles.js';

/** The main port listens on this machine only. Phones on the network use a port of their own. */
const HOST = '127.0.0.1';
const AUTH_TIMEOUT_MS = 10_000;
const MAX_PAIR_ATTEMPTS = 5;
const MAX_MESSAGE_BYTES = 256 * 1024;
const HEARTBEAT_MS = 30_000;

const CLOSE_AUTH = 4001;
const CLOSE_PROTOCOL = 4002;

export interface ApiServerOptions {
  core: NodeCore;
  /** 0 picks a free port, for tests. */
  port: number;
  log?: (message: string) => void;
  /** The folder with the built web app. */
  webDir?: string;
  /** The secret this start proves itself with (`localProof.ts`); unset in tests that do not need it. */
  localProof?: string;
}

export interface ApiServer {
  port: number;
  /** Opens the network port with this certificate. */
  startLan(port: number, tls: NodeTls): Promise<number>;
  /** New addresses: a new certificate, same port. */
  setLanTls(tls: NodeTls): void;
  stopLan(): Promise<void>;
  close(): Promise<void>;
}

interface Connection {
  ws: WebSocket;
  /** Came in over the network port rather than this machine's own. */
  overNetwork: boolean;
  nonce: string;
  client: AuthedClient | null;
  subscriptions: Map<Topic, () => void>;
  pairAttempts: number;
  authTimer: NodeJS.Timeout;
  alive: boolean;
  sink: Sink;
}

/**
 * The only way into the node from outside its process. Data moves over one WebSocket, and
 * nothing is said on it without a paired key, on loopback included (plan 3.6). Beside it
 * the server hands out the web app's own files, which hold no data, and the tool endpoint
 * that agents call with a token of their own.
 */
export async function startApiServer(options: ApiServerOptions): Promise<ApiServer> {
  const { core } = options;
  const log = options.log ?? (() => undefined);
  const connections = new Set<Connection>();
  let port = options.port;

  let lan: { server: LanServer; port: number; tls: NodeTls } | null = null;

  const http: Server = createServer((request, response) => handleRequest(request, response, false));

  /** `secure` is true for the network port's HTTPS side. */
  function handleRequest(request: IncomingMessage, response: ServerResponse, secure: boolean): void {
    const path = (request.url ?? '').split('?')[0] ?? '';
    // The setup page on plain HTTP loads this to learn whether the phone trusts the node.
    if (secure && path === TRUST_PROBE_PATH && hostAllowed(request)) {
      response.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store', 'cross-origin-resource-policy': 'cross-origin' }).end(TRUST_PROBE);
      return;
    }
    // A previewed page runs as an origin of its own, so what it loads says "Origin: null".
    if (path.startsWith(PREVIEW_PREFIX) && hostAllowed(request) && [undefined, 'null', ...origins()].includes(request.headers.origin)) {
      core.previews.serve(request, response);
      return;
    }
    // Agents run on this machine: the tool server is never reachable from the network.
    // A remote tool server, reached through the node, which checks the agent may use it and adds the key.
    const remote = !secure && allowed(request) ? TOOL_SERVER_PATH.exec(path) : null;
    if (remote?.[1]) {
      const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
      const target = token ? core.remoteToolServer(token, remote[1]) : null;
      if (!target) {
        response.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'This agent may not use that tool server now.' }));
        return;
      }
      forwardToRemote(request, response, target.url, target.key).catch((error: unknown) => {
        log(`Tool server request failed: ${errorMessage(error)}`);
        if (!response.headersSent) response.writeHead(502);
        response.end();
      });
      return;
    }
    if (path === TOOL_PATH && !secure && allowed(request)) {
      handleToolRequest(core, request, response).catch((error: unknown) => {
        log(`Tool request failed: ${errorMessage(error)}`);
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
      return;
    }
    if (!allowed(request)) {
      response.writeHead(403, { 'content-type': 'text/plain' }).end('Forbidden\n');
      return;
    }
    // Only on this computer's own port, never the network one.
    if (path === LOCAL_PROOF_PATH && !secure && options.localProof) {
      const nonce = new URL(request.url ?? '', 'http://local').searchParams.get('nonce') ?? '';
      if (!NONCE.test(nonce)) {
        response.writeHead(400, { 'content-type': 'text/plain' }).end('Bad challenge\n');
        return;
      }
      response.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end(proofFor(options.localProof, request.socket.localPort ?? 0, nonce));
      return;
    }
    serveWebFile(options.webDir ?? DEFAULT_WEB_DIR, request, response, request.headers.host ?? '', secure);
  }
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });

  // A page on another site can open a WebSocket to localhost, and a hostile DNS name can
  // point at it. Both are refused before the upgrade.
  const loopbackHosts = (): string[] => [`127.0.0.1:${port}`, `localhost:${port}`];
  const lanHosts = (): string[] => (lan ? ['127.0.0.1', 'localhost', ...lan.tls.addresses].map((a) => `${a}:${lan!.port}`) : []);
  const hosts = (): string[] => [...loopbackHosts(), ...lanHosts()];
  const origins = (): string[] => [...loopbackHosts().map((h) => `http://${h}`), ...lanHosts().map((h) => `https://${h}`)];
  function hostAllowed(request: IncomingMessage): boolean {
    return hosts().includes(request.headers.host ?? '');
  }
  function allowed(request: IncomingMessage): boolean {
    if (!hostAllowed(request)) return false;
    const { origin } = request.headers;
    return origin === undefined || origins().includes(origin);
  }

  function handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    // From here the socket is ours: a peer that resets it must not end the node.
    socket.on('error', () => socket.destroy());
    const path = (request.url ?? '').split('?')[0];
    if (path !== WS_PATH || !allowed(request)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    const overNetwork = (request.socket as { encrypted?: boolean }).encrypted === true;
    wss.handleUpgrade(request, socket, head, (ws) => accept(ws, overNetwork));
  }
  http.on('upgrade', handleUpgrade);

  function send(connection: Connection, message: ServerMessage): void {
    if (connection.ws.readyState === connection.ws.OPEN) connection.ws.send(JSON.stringify(message));
  }

  function fail(connection: Connection, code: ErrorCode, message: string, closeCode: number | null): void {
    send(connection, { t: 'error', code, message, fatal: closeCode !== null });
    if (closeCode !== null) connection.ws.close(closeCode);
  }

  function accept(ws: WebSocket, overNetwork: boolean): void {
    const connection: Connection = {
      ws,
      overNetwork,
      nonce: newNonce(),
      client: null,
      subscriptions: new Map(),
      pairAttempts: 0,
      authTimer: setTimeout(() => {
        fail(connection, 'not_authenticated', 'No sign-in arrived in time.', CLOSE_AUTH);
      }, AUTH_TIMEOUT_MS),
      alive: true,
      sink: {
        snapshot: (topic, seq, state) => send(connection, { t: 'snapshot', topic, seq, state }),
        event: (topic, event) => send(connection, { t: 'event', topic, event }),
      },
    };
    connections.add(connection);
    ws.on('pong', () => {
      connection.alive = true;
    });
    ws.on('error', (error) => log(`Connection error: ${errorMessage(error)}`));
    ws.on('close', () => {
      clearTimeout(connection.authTimer);
      for (const unsubscribe of connection.subscriptions.values()) unsubscribe();
      connection.subscriptions.clear();
      connections.delete(connection);
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        fail(connection, 'bad_message', 'Only text messages are accepted.', CLOSE_PROTOCOL);
        return;
      }
      try {
        handle(connection, (data as Buffer).toString('utf8'));
      } catch (error) {
        // A bug or a failing disk. The client is told, the cause is logged, nothing is hidden.
        log(`Failed to handle a message: ${errorMessage(error)}`);
        core.health.report('api', { state: 'degraded', reason: `A request failed: ${errorMessage(error)}` });
        fail(connection, 'internal', 'The node could not process that message.', null);
      }
    });
    send(connection, { t: 'hello', protocol: PROTOCOL_VERSION, nonce: connection.nonce });
  }

  function handle(connection: Connection, text: string): void {
    let message: ClientMessage;
    try {
      message = ClientMessage.parse(JSON.parse(text));
    } catch {
      fail(connection, 'bad_message', 'That message is not valid.', connection.client ? null : CLOSE_PROTOCOL);
      return;
    }

    if (message.t === 'pair') {
      if (connection.client) {
        fail(connection, 'bad_message', 'This connection is already signed in.', null);
        return;
      }
      connection.pairAttempts += 1;
      const result = core.pair(message.code, message.publicKey, message.deviceName);
      if (result.ok) {
        send(connection, { t: 'paired', clientId: result.client.id, scope: result.client.scope, nodeKey: core.nodeKey });
      } else {
        fail(
          connection,
          result.code,
          result.message,
          connection.pairAttempts >= MAX_PAIR_ATTEMPTS ? CLOSE_AUTH : null,
        );
      }
      return;
    }

    if (message.t === 'peek') {
      if (connection.client) {
        fail(connection, 'bad_message', 'This connection is already signed in.', null);
        return;
      }
      connection.pairAttempts += 1;
      const result = core.peekInvite(message.code);
      if (result.ok) send(connection, { t: 'invite', invite: result.invite });
      else fail(connection, result.code, result.message, connection.pairAttempts >= MAX_PAIR_ATTEMPTS ? CLOSE_AUTH : null);
      return;
    }

    if (message.t === 'auth') {
      if (connection.client) {
        fail(connection, 'bad_message', 'This connection is already signed in.', null);
        return;
      }
      const result = core.authenticate(message.clientId, connection.nonce, message.signature);
      if (!result.ok) {
        fail(connection, result.code, result.message, CLOSE_AUTH);
        return;
      }
      clearTimeout(connection.authTimer);
      connection.client = result.client;
      send(connection, {
        t: 'ready',
        nodeId: core.nodeId,
        clientId: result.client.id,
        scope: result.client.scope,
        nodeKey: core.nodeKey,
      });
      return;
    }

    // Everything below needs a signed-in client, checked again each time so that a
    // revoked or re-scoped client loses access at once.
    const client = connection.client ? core.currentClient(connection.client.id) : null;
    if (!client) {
      fail(
        connection,
        connection.client ? 'revoked' : 'not_authenticated',
        connection.client ? 'Access for this device was revoked.' : 'Sign in first.',
        CLOSE_AUTH,
      );
      return;
    }
    connection.client = client;

    switch (message.t) {
      case 'command': {
        const parsed = parseCommand(message.command);
        const receipt = parsed.ok
          ? core.execute(client, message.id, parsed.command)
          : ({
              commandId: message.id,
              status: 'rejected',
              error: { code: parsed.code, message: parsed.message },
            } as const);
        send(connection, { t: 'receipt', receipt });
        return;
      }
      case 'subscribe': {
        const topic = message.topic as Topic;
        connection.subscriptions.get(topic)?.();
        connection.subscriptions.delete(topic);
        const result = core.subscribe(topic, message.afterSeq, connection.sink, client);
        if (result.ok) connection.subscriptions.set(topic, result.unsubscribe);
        else fail(connection, result.code, result.message, null);
        return;
      }
      case 'query': {
        const { id, query } = message;
        core.query(client, query.type, query.payload).then(
          (result) =>
            send(
              connection,
              result.ok
                ? { t: 'result', id, ok: true, data: result.data }
                : { t: 'result', id, ok: false, error: { code: result.code, message: result.message } },
            ),
          (error: unknown) => {
            log(`Query failed: ${errorMessage(error)}`);
            send(connection, { t: 'result', id, ok: false, error: { code: 'internal', message: 'The node could not answer that.' } });
          },
        );
        return;
      }
      case 'unsubscribe': {
        const topic = message.topic as Topic;
        connection.subscriptions.get(topic)?.();
        connection.subscriptions.delete(topic);
        return;
      }
      default:
        message satisfies never;
    }
  }

  // A teammate whose role or projects changed reconnects, and comes back with what they may see now.
  const stopAccessListener = core.onAccessChanged((clientId) => {
    for (const connection of connections) {
      if (connection.client?.id === clientId) connection.ws.close(1012, 'Your access changed.');
    }
  });

  const stopRevokedListener = core.onClientRevoked((clientId) => {
    for (const connection of connections) {
      if (connection.client?.id === clientId) {
        fail(connection, 'revoked', 'Access for this device was revoked.', CLOSE_AUTH);
      }
    }
  });

  const heartbeat = setInterval(() => {
    for (const connection of connections) {
      if (!connection.alive) {
        connection.ws.terminate();
        continue;
      }
      connection.alive = false;
      connection.ws.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(options.port, HOST, () => {
      http.off('error', reject);
      resolve();
    });
  });
  port = (http.address() as AddressInfo).port;
  http.on('error', (error) => {
    core.health.report('api', { state: 'degraded', reason: errorMessage(error) });
  });
  core.health.report('api', { state: 'ok' });
  core.toolUrl = `http://${HOST}:${port}${TOOL_PATH}`;

  async function stopLan(): Promise<void> {
    if (!lan) return;
    const { server } = lan;
    lan = null;
    // A device connected over the network loses the connection at once.
    for (const connection of connections) if (connection.overNetwork) connection.ws.terminate();
    await server.close();
  }

  return {
    port,
    async startLan(lanPort, tls) {
      if (lan) return lan.port;
      const server = await startLanServer(lanPort, tls, {
        request: (request, response) => handleRequest(request, response, true),
        upgrade: handleUpgrade,
        setup: (request, response) => {
          if (!lan) return void response.writeHead(503).end();
          serveSetup(request, response, { port: lan.port, tls: lan.tls }, lanHosts().includes(request.headers.host ?? ''));
        },
      });
      lan = { server, port: server.port, tls };
      return server.port;
    },
    setLanTls(tls) {
      if (!lan) return;
      lan.server.setTls(tls);
      lan.tls = tls;
    },
    stopLan,
    async close() {
      clearInterval(heartbeat);
      await stopLan();
      stopRevokedListener();
      stopAccessListener();
      for (const connection of connections) connection.ws.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      // An open browser keeps its connections alive and would hold the stop forever.
      const closed = new Promise<void>((resolve, reject) => http.close((error) => (error ? reject(error) : resolve())));
      http.closeAllConnections();
      await closed;
      core.health.report('api', { state: 'off', reason: 'The node is stopping.' });
    },
  };
}
