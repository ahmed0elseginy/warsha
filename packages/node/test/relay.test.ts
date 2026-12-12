import {
  answerClientHandshake,
  generateKeyPair,
  NodeClient,
  nodeUrl,
  pairWithNode,
  relayRoute,
  startClientHandshake,
  type RelayTarget,
} from '@warsha/client-runtime';
import { generateKeyPairSync } from 'node:crypto';
import { createServer as createPlainServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { WebSocket as RawSocket } from 'ws';
import { startRelay, type Relay } from '../../relay/src/relay.js';
import { readLocalIdentity } from '../src/localClient.js';
import { startNode, type RunningNode } from '../src/node.js';
import { onCleanup, tempDir, waitFor } from './helpers.js';

const SECRET = 'a-relay-secret-for-tests';

async function relay(): Promise<Relay> {
  const started = await startRelay({ port: 0, host: '127.0.0.1', secret: SECRET, webDir: tempDir() });
  onCleanup(() => started.close());
  return started;
}

async function node(): Promise<{ node: RunningNode; operator: NodeClient }> {
  const running = await startNode({ dataDir: tempDir(), port: 0, networkPort: 0, addresses: () => [] });
  onCleanup(() => running.stop());
  const identity = readLocalIdentity(running.core.dataDir);
  if (!identity) throw new Error('no local identity');
  const operator = new NodeClient({ url: nodeUrl('127.0.0.1', running.port), identity, reconnect: { minMs: 20, maxMs: 100 } });
  onCleanup(() => operator.close());
  operator.connect();
  await operator.whenReady();
  return { node: running, operator };
}

type Status = { url: string | null; state: string; reason: string | null; nodeKey: string; hasSecret: boolean };
const status = (operator: NodeClient) => operator.query('relay.status', {}) as Promise<Status>;

async function connected(operator: NodeClient): Promise<Status> {
  let now = await status(operator);
  for (let i = 0; i < 200 && now.state !== 'connected'; i += 1) {
    await new Promise((r) => setTimeout(r, 20));
    now = await status(operator);
  }
  return now;
}

describe('the encrypted tunnel', () => {
  it('opens only with the key the client expects, and refuses altered frames', async () => {
    const nodeKey = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
    const impostor = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });

    const client = await startClientHandshake(nodeKey.x!);
    const real = await answerClientHandshake(client.hello, nodeKey);
    const cipher = await client.finish(real.reply);
    const frame = await cipher.seal('{"t":"auth"}');
    expect(await real.cipher.open(frame)).toBe('{"t":"auth"}');
    // A repeated frame no longer opens: the counter moved on.
    await expect(real.cipher.open(frame)).rejects.toThrow();

    const second = await startClientHandshake(nodeKey.x!);
    const fake = await answerClientHandshake(second.hello, impostor);
    await expect(second.finish(fake.reply)).rejects.toThrow(/without its key/);

    const third = await startClientHandshake(nodeKey.x!);
    const answer = await answerClientHandshake(third.hello, nodeKey);
    const thirdCipher = await third.finish(answer.reply);
    const sealed = await answer.cipher.seal('hello');
    sealed[0] = sealed[0]! ^ 1;
    await expect(thirdCipher.open(sealed)).rejects.toThrow();
  });
});

describe('reaching a node through a relay', () => {
  it('pairs a phone through the relay and lets it work like one at home', async () => {
    const r = await relay();
    const { node: running, operator } = await node();
    expect(await status(operator)).toMatchObject({ url: null, state: 'off', hasSecret: false });
    await expect(operator.command({ type: 'relay.set', payload: { url: `http://127.0.0.1:${r.port}` } })).rejects.toThrow(/secret/);
    await operator.command({ type: 'relay.set', payload: { url: `http://127.0.0.1:${r.port}/`, secret: SECRET } });
    const live = await connected(operator);
    expect(live).toMatchObject({ url: `http://127.0.0.1:${r.port}`, state: 'connected', hasSecret: true, nodeKey: running.core.nodeKey });
    expect(running.core.nodeState().relay).toEqual({ url: `http://127.0.0.1:${r.port}` });
    expect(r.routes()).toHaveLength(1);

    const target: RelayTarget = { relay: `http://127.0.0.1:${r.port}`, nodeKey: live.nodeKey };
    const { code } = (await operator.command({ type: 'pairing.createCode', payload: { scope: 'answer' } })) as { code: string };
    const phone = await pairWithNode({ url: target, code, deviceName: 'Phone away' });
    expect(phone).toMatchObject({ scope: 'answer', nodeKey: running.core.nodeKey });

    const away = new NodeClient({ url: target, identity: phone, reconnect: { minMs: 20, maxMs: 100 } });
    onCleanup(() => away.close());
    away.connect();
    await away.whenReady();
    const network = await away.query('node.network', {});
    expect(network).toMatchObject({ lan: false });

    // The phone cannot do what its scope does not allow, through the relay as at home.
    await expect(away.command({ type: 'network.set', payload: { lan: true } })).rejects.toThrow(/permission/);

    // Revoking it ends the session through the relay too.
    await operator.command({ type: 'client.revoke', payload: { clientId: phone.clientId } });
    await waitFor(() => away.status === 'rejected', 'the revoked phone to be refused');
  });

  it('a phone that expects another key never reaches anything', async () => {
    const r = await relay();
    const { operator } = await node();
    await operator.command({ type: 'relay.set', payload: { url: `http://127.0.0.1:${r.port}`, secret: SECRET } });
    await connected(operator);
    const stranger = await generateKeyPair();
    // Another key names another route, which no node holds.
    const away = new NodeClient({ url: { relay: `http://127.0.0.1:${r.port}`, nodeKey: stranger.publicKey }, identity: { clientId: 'x', ...stranger }, reconnect: { minMs: 20, maxMs: 50 } });
    onCleanup(() => away.close());
    away.connect();
    await new Promise((r2) => setTimeout(r2, 300));
    expect(away.status).not.toBe('ready');
  });

  it('turns a node with the wrong secret away, and leaving the relay ends relayed sessions', async () => {
    const r = await relay();
    const { node: running, operator } = await node();
    await operator.command({ type: 'relay.set', payload: { url: `http://127.0.0.1:${r.port}`, secret: 'not-the-right-secret-at-all' } });
    let now = await status(operator);
    for (let i = 0; i < 200 && now.state !== 'refused'; i += 1) {
      await new Promise((r2) => setTimeout(r2, 20));
      now = await status(operator);
    }
    expect(now).toMatchObject({ state: 'refused' });
    expect(now.reason).toMatch(/secret/);
    expect(r.routes()).toHaveLength(0);

    await operator.command({ type: 'relay.set', payload: { url: `http://127.0.0.1:${r.port}`, secret: SECRET } });
    const live = await connected(operator);
    const { code } = (await operator.command({ type: 'pairing.createCode', payload: { scope: 'view' } })) as { code: string };
    const target = { relay: `http://127.0.0.1:${r.port}`, nodeKey: live.nodeKey };
    const phone = await pairWithNode({ url: target, code, deviceName: 'Phone' });
    const away = new NodeClient({ url: target, identity: phone, reconnect: { minMs: 20, maxMs: 50 } });
    onCleanup(() => away.close());
    away.connect();
    await away.whenReady();

    await operator.command({ type: 'relay.set', payload: { url: null } });
    await waitFor(() => away.status !== 'ready', 'the relayed session to end');
    expect((await status(operator)).state).toBe('off');
    expect(running.core.nodeState().relay).toEqual({ url: null });
  });
});

describe('relay limits', () => {
  it('counts clients still waiting for the node, and caps connections from one address', async () => {
    const r = await relay();
    const { operator } = await node();
    await operator.command({ type: 'relay.set', payload: { url: `http://127.0.0.1:${r.port}`, secret: SECRET } });
    const live = await connected(operator);
    const route = await relayRoute(live.nodeKey);
    const sockets: RawSocket[] = [];
    onCleanup(() => sockets.forEach((s) => s.terminate()));
    // Clients that never say anything: they wait, and each one counts.
    for (let i = 0; i < 32; i += 1) {
      const socket = new RawSocket(`ws://127.0.0.1:${r.port}/c/${route}`);
      sockets.push(socket);
      await new Promise<void>((done, fail) => {
        socket.once('open', () => done());
        socket.once('error', fail);
      });
    }
    const extra = new RawSocket(`ws://127.0.0.1:${r.port}/c/${route}`);
    sockets.push(extra);
    const refused = await new Promise<string>((done) => {
      extra.once('unexpected-response', (_req, res) => done(String(res.statusCode)));
      extra.once('open', () => done('open'));
      extra.once('error', () => undefined);
    });
    expect(refused).toBe('429');
  });
});

describe('previews through the relay', () => {
  type Reply = { status: number; headers: Record<string, string | string[] | undefined>; body: string };
  const get = (port: number, url: string, cookie?: string) =>
    new Promise<Reply>((done, fail) => {
      const link = new URL(url);
      const req = httpRequest(
        { host: '127.0.0.1', port, path: `${link.pathname}${link.search}`, headers: { host: link.host, ...(cookie ? { cookie } : {}) } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => done({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString() }));
        },
      );
      req.on('error', fail);
      req.end();
    });

  it('opens a dev server for one device, and for whoever holds a share link until it is revoked', async () => {
    const dev = createPlainServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'x-frame-options': 'DENY', 'set-cookie': 'theirs=1; Domain=localhost; Path=/', 'x-seen-cookie': req.headers.cookie ?? '' });
      res.end('<h1>Checkout</h1>');
    });
    await new Promise<void>((done) => dev.listen(0, '127.0.0.1', done));
    onCleanup(() => new Promise<void>((done) => dev.close(() => done())));
    const devPort = (dev.address() as AddressInfo).port;

    const r = await relay();
    const { operator } = await node();
    await operator.command({ type: 'project.create', payload: { name: 'Here', path: process.cwd() } });
    await expect(operator.query('ports.openRemote', { port: devPort })).rejects.toThrow(/relay/);
    await operator.command({ type: 'relay.set', payload: { url: `http://localhost:${r.port}`, secret: SECRET } });
    await connected(operator);

    const { url } = (await operator.query('ports.openRemote', { port: devPort })) as { url: string };
    expect(new URL(url).hostname).toMatch(/^p[0-9a-f]{48}\.localhost$/);
    // The bare address lets no one in.
    expect((await get(r.port, new URL('/', url).toString())).status).toBe(403);
    const first = await get(r.port, url);
    expect(first.status).toBe(303);
    const cookie = String(first.headers['set-cookie']).split(';')[0]!;
    // The link works once.
    expect((await get(r.port, url)).status).toBe(403);
    const page = await get(r.port, new URL('/', url).toString(), `${cookie}; theirs=1`);
    expect(page.status).toBe(200);
    expect(page.body).toBe('<h1>Checkout</h1>');
    expect(page.headers['x-frame-options']).toBeUndefined();
    expect(page.headers['x-seen-cookie']).toBe('theirs=1');
    // A cookie for the relay's whole domain is narrowed to this preview's own address.
    expect(String(page.headers['set-cookie'])).not.toMatch(/domain/i);

    const share = (await operator.query('shares.create', { port: devPort, minutes: 15 })) as { id: string; url: string };
    const a = await get(r.port, share.url);
    const b = await get(r.port, share.url);
    expect([a.status, b.status]).toEqual([303, 303]);
    const shareCookie = String(a.headers['set-cookie']).split(';')[0]!;
    expect((await get(r.port, new URL('/', share.url).toString(), shareCookie)).status).toBe(200);
    const listed = (await operator.query('shares.list', {})) as { shares: Array<{ id: string; opens: number; port: number }> };
    expect(listed.shares).toEqual([expect.objectContaining({ id: share.id, opens: 2, port: devPort })]);

    await operator.query('shares.revoke', { id: share.id });
    expect((await get(r.port, new URL('/', share.url).toString(), shareCookie)).status).toBe(403);
    expect((await get(r.port, share.url)).status).toBe(410);
    // The device's own link is untouched by the share's end.
    expect((await get(r.port, new URL('/', url).toString(), cookie)).status).toBe(200);

    // Leaving the relay ends them all.
    await operator.command({ type: 'relay.set', payload: { url: null } });
    expect(((await operator.query('shares.list', {})) as { shares: unknown[] }).shares).toEqual([]);
  });
});
