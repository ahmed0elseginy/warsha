import {
  CommandRejectedError,
  createWarshaStore,
  NodeClient,
  nodeUrl,
  pairWithNode,
  sign,
  type Identity,
} from '@warsha/client-runtime';
import { authChallenge, NodeState, ServerMessage, type ClientMessage, type ClientScope } from '@warsha/contracts';
import { describe, expect, it } from 'vitest';
import { WebSocket as RawSocket } from 'ws';
import { readLocalIdentity } from '../src/localClient.js';
import { startNode, type RunningNode } from '../src/node.js';
import { onCleanup, tempDir, waitFor } from './helpers.js';

async function start(dataDir = tempDir(), port = 0): Promise<RunningNode> {
  const node = await startNode({ dataDir, port });
  onCleanup(() => node.stop());
  return node;
}

function clientFor(node: RunningNode, identity: Identity): NodeClient {
  const client = new NodeClient({ url: nodeUrl('127.0.0.1', node.port), identity, reconnect: { minMs: 20, maxMs: 100 } });
  onCleanup(() => client.close());
  client.connect();
  return client;
}

/** The command line's own identity: scope operate. */
async function operatorOf(node: RunningNode): Promise<NodeClient> {
  const identity = readLocalIdentity(node.core.dataDir);
  if (!identity) throw new Error('no local identity');
  const client = clientFor(node, identity);
  await client.whenReady();
  return client;
}

async function pairDevice(node: RunningNode, operator: NodeClient, scope: ClientScope, name = 'Phone') {
  const { code } = await operator.command({ type: 'pairing.createCode', payload: { scope } });
  return pairWithNode({ url: nodeUrl('127.0.0.1', node.port), code, deviceName: name });
}

/** A bare socket, for sending what the real client never would. */
function rawSocket(node: RunningNode, options: { origin?: string; host?: string } = {}) {
  const ws = new RawSocket(nodeUrl('127.0.0.1', node.port), {
    origin: options.origin,
    headers: options.host ? { host: options.host } : undefined,
  });
  onCleanup(() => ws.terminate());
  const messages: ServerMessage[] = [];
  let closed: number | null = null;
  let refused = false;
  ws.on('message', (data: Buffer) => messages.push(ServerMessage.parse(JSON.parse(data.toString('utf8')))));
  ws.on('close', (code) => (closed = code));
  ws.on('unexpected-response', () => (refused = true));
  ws.on('error', () => (refused = true));
  return {
    messages,
    send: (message: ClientMessage | Record<string, unknown>) => ws.send(JSON.stringify(message)),
    closeCode: () => closed,
    refused: () => refused,
    async next(type: ServerMessage['t']): Promise<ServerMessage> {
      await waitFor(() => messages.some((m) => m.t === type), `a "${type}" message`);
      const index = messages.findIndex((m) => m.t === type);
      return messages.splice(index, 1)[0] as ServerMessage;
    },
  };
}

async function rawSignedIn(node: RunningNode) {
  const identity = readLocalIdentity(node.core.dataDir);
  if (!identity) throw new Error('no local identity');
  const socket = rawSocket(node);
  const hello = await socket.next('hello');
  if (hello.t !== 'hello') throw new Error('unreachable');
  socket.send({
    t: 'auth',
    clientId: identity.clientId,
    signature: await sign(identity.privateKey, authChallenge(hello.nonce)),
  });
  await socket.next('ready');
  return socket;
}

describe('the door', () => {
  it('serves no data over plain HTTP, only the web app\'s own files', async () => {
    const node = await start();
    for (const path of ['/ws', '/api', '/projects', '/node.json']) {
      const response = await fetch(`http://127.0.0.1:${node.port}${path}`);
      expect([404, 426], path).toContain(response.status);
    }
  });

  it('refuses a command from a connection that has not signed in', async () => {
    const node = await start();
    const socket = rawSocket(node);
    await socket.next('hello');

    socket.send({ t: 'command', id: 'c1', command: { type: 'pairing.createCode', payload: { scope: 'operate' } } });

    expect(await socket.next('error')).toMatchObject({ code: 'not_authenticated', fatal: true });
    await waitFor(() => socket.closeCode() !== null, 'the socket to close');
    expect(node.core.nodeState().clients).toHaveLength(1);
  });

  it('refuses a web page from another site, and a foreign host name', async () => {
    const node = await start();
    const page = rawSocket(node, { origin: 'http://evil.example' });
    const rebound = rawSocket(node, { host: `evil.example:${node.port}` });
    const sameOrigin = rawSocket(node, { origin: `http://localhost:${node.port}` });

    await waitFor(() => page.refused() && rebound.refused(), 'both to be refused');
    expect(page.messages).toEqual([]);
    expect(rebound.messages).toEqual([]);
    expect(await sameOrigin.next('hello')).toMatchObject({ t: 'hello', protocol: 1 });
  });

  it('closes a connection that sends something that is not a message', async () => {
    const node = await start();
    const socket = rawSocket(node);
    await socket.next('hello');

    socket.send({ t: 'make-me-admin' });

    expect(await socket.next('error')).toMatchObject({ code: 'bad_message', fatal: true });
  });
});

describe('paired devices', () => {
  it('pairs with a code, signs in with its key, and is held to its scope', async () => {
    const node = await start();
    const operator = await operatorOf(node);
    const identity = await pairDevice(node, operator, 'view');
    const viewer = clientFor(node, identity);
    await viewer.whenReady();

    expect(viewer.scope).toBe('view');
    const attempt = viewer.command({ type: 'project.create', payload: { name: 'Shop', path: node.core.dataDir } });
    await expect(attempt).rejects.toBeInstanceOf(CommandRejectedError);
    await expect(attempt).rejects.toMatchObject({ code: 'forbidden' });
    expect(node.core.nodeState().projects).toEqual([]);
  });

  it('cuts off a device the moment it is revoked', async () => {
    const node = await start();
    const operator = await operatorOf(node);
    const identity = await pairDevice(node, operator, 'operate');
    const device = clientFor(node, identity);
    await device.whenReady();

    await operator.command({ type: 'client.revoke', payload: { clientId: identity.clientId } });

    await waitFor(() => device.status === 'rejected', 'the device to be refused');
    expect(device.lastError).toMatch(/revoked/);
    const again = clientFor(node, identity);
    await expect(again.whenReady()).rejects.toThrow(/revoked/);
  });

  it('fails pairing with a wrong code', async () => {
    const node = await start();
    await expect(
      pairWithNode({ url: nodeUrl('127.0.0.1', node.port), code: 'AAAA-AAAA', deviceName: 'Phone' }),
    ).rejects.toThrow(/wrong, used or expired/);
  });
});

describe('commands over the wire', () => {
  it('answers a resent command from its receipt', async () => {
    const node = await start();
    const socket = await rawSignedIn(node);
    const message = {
      t: 'command',
      id: 'cmd-1',
      command: { type: 'project.create', payload: { name: 'Shop', path: node.core.dataDir } },
    } as const;

    socket.send(message);
    const first = await socket.next('receipt');
    socket.send(message);
    const second = await socket.next('receipt');

    expect(first).toMatchObject({ receipt: { status: 'accepted' } });
    expect(second).toEqual(first);
    await node.core.idle();
    expect(node.core.nodeState().projects).toHaveLength(1);
  });

  it('rejects an unknown command and a wrong payload without running anything', async () => {
    const node = await start();
    const socket = await rawSignedIn(node);

    socket.send({ t: 'command', id: 'c1', command: { type: 'node.shutdown', payload: {} } });
    expect(await socket.next('receipt')).toMatchObject({ receipt: { status: 'rejected', error: { code: 'unknown_command' } } });

    socket.send({ t: 'command', id: 'c2', command: { type: 'project.create', payload: { name: '', path: 5 } } });
    expect(await socket.next('receipt')).toMatchObject({ receipt: { status: 'rejected', error: { code: 'invalid_payload' } } });
  });

  it('catches a client up with the events it missed', async () => {
    const node = await start();
    const operator = await operatorOf(node);
    await operator.command({ type: 'project.create', payload: { name: 'Shop', path: node.core.dataDir } });
    await node.core.idle();
    const socket = await rawSignedIn(node);

    socket.send({ t: 'subscribe', topic: 'node', afterSeq: 0 });

    await waitFor(() => socket.messages.some((m) => m.t === 'event' && m.event.type === 'project.ready'), 'catch-up');
    const types = socket.messages.flatMap((m) => (m.t === 'event' ? [m.event.type] : []));
    expect(types).toContain('project.registered');
    expect(types.some((t) => t.startsWith('pairing.'))).toBe(false);
    expect(socket.messages.some((m) => m.t === 'snapshot')).toBe(false);
  });
});

describe('the client store', () => {
  it('follows the node through events and ends up equal to a fresh snapshot', async () => {
    const node = await start();
    const operator = await operatorOf(node);
    const { store, watchProject } = createWarshaStore(operator);
    await waitFor(() => store.getState().node !== null && store.getState().health !== null, 'first snapshots');

    const { projectId } = await operator.command({
      type: 'project.create',
      payload: { name: 'Shop', path: node.core.dataDir },
    });
    await waitFor(() => store.getState().node?.projects[0]?.status === 'ready', 'the project to be ready');
    await operator.command({ type: 'project.rename', payload: { projectId, name: 'Workshop' } });
    const device = await pairDevice(node, operator, 'answer', 'Tablet');
    await operator.command({ type: 'client.revoke', payload: { clientId: device.clientId } });
    await waitFor(() => store.getState().node?.clients.some((c) => c.revoked) === true, 'the revocation');

    expect(store.getState().node).toEqual(NodeState.parse(node.core.nodeState()));
    expect(store.getState().node?.projects).toMatchObject([{ name: 'Workshop', status: 'ready' }]);
    const health = store.getState().health?.services.map((s) => `${s.service}:${s.state}`) ?? [];
    expect(health.filter((line) => !line.startsWith('outbox:'))).toEqual(['api:ok', 'config:ok', 'node-store:ok', 'scheduler:ok', 'sealed-store:ok']);
    expect(health.every((line) => line.endsWith(':ok'))).toBe(true);

    watchProject(projectId);
    await waitFor(() => store.getState().projects[projectId] !== undefined, 'the project snapshot');
    expect(store.getState().projects[projectId]?.stages.map((s) => s.key)).toEqual([
      'planning',
      'build',
      'test',
      'docs',
      'review',
    ]);
    await operator.command({
      type: 'project.setStages',
      payload: { projectId, stages: [{ key: 'build', name: 'Build' }, { key: 'review', name: 'Review' }] },
    });
    await waitFor(() => store.getState().projects[projectId]?.stages.length === 2, 'the new stages');
  });

  it('survives a node restart: reconnects, delivers what was sent while offline, and resumes', async () => {
    const dataDir = tempDir();
    const first = await startNode({ dataDir, port: 0 });
    const port = first.port;
    const identity = readLocalIdentity(dataDir);
    if (!identity) throw new Error('no local identity');
    const client = new NodeClient({ url: nodeUrl('127.0.0.1', port), identity, reconnect: { minMs: 20, maxMs: 100 } });
    onCleanup(() => client.close());
    client.connect();
    const { store } = createWarshaStore(client);
    const { projectId } = await client.command({ type: 'project.create', payload: { name: 'Shop', path: dataDir } });
    await waitFor(() => store.getState().node?.projects[0]?.status === 'ready', 'the project to be ready');

    await first.stop();
    await waitFor(() => store.getState().status === 'offline', 'the client to notice');
    const syncedBefore = store.getState().syncedAt;
    const sentWhileOffline = client.command({ type: 'project.rename', payload: { projectId, name: 'Workshop' } });

    await start(dataDir, port);

    await expect(sentWhileOffline).resolves.toEqual({});
    await waitFor(() => store.getState().node?.projects[0]?.name === 'Workshop', 'the rename to arrive');
    expect(store.getState().status).toBe('ready');
    expect(store.getState().syncedAt).toBeGreaterThanOrEqual(syncedBefore ?? 0);
  });
});

describe('one node per data folder', () => {
  it('refuses to start a second node on the same folder', async () => {
    const node = await start();
    await expect(startNode({ dataDir: node.core.dataDir, port: 0 })).rejects.toThrow(/already running/);
  });
});
