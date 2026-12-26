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
import { generateKeyPairSync, sign } from 'node:crypto';
import { createServer as createPlainServer, request as httpRequest } from 'node:http';
import { connect as connectSocket, type AddressInfo } from 'node:net';
import { PassThrough, Writable } from 'node:stream';
import { RelayPreviews } from '../src/network/relayPreviews.js';
import { describe, expect, it } from 'vitest';
import { WebSocket as RawSocket } from 'ws';
import { addressKey, registerChallenge, startRelay, type Relay } from '../../relay/src/relay.js';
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

  it('keeps running when a stranger sends a frame that breaks the protocol', async () => {
    const r = await relay();
    // A client must mask its frames; this one does not, which is an error on the relay's socket.
    const socket = connectSocket(r.port, '127.0.0.1');
    onCleanup(() => void socket.destroy());
    await new Promise<void>((resolve) => socket.once('connect', () => resolve()));
    socket.write('GET /node HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
    await new Promise<void>((resolve) => socket.once('data', () => resolve()));
    socket.write(Buffer.from([0x81, 0x01, 0x41]));
    await new Promise<void>((resolve) => socket.once('close', () => resolve()));
    // Still there for everyone else.
    const { operator } = await node();
    await operator.command({ type: 'relay.set', payload: { url: `http://127.0.0.1:${r.port}`, secret: SECRET } });
    expect((await connected(operator)).state).toBe('connected');
  });

  it('asks for the secret again before using another relay address', async () => {
    const r = await relay();
    const { operator } = await node();
    await operator.command({ type: 'relay.set', payload: { url: `http://127.0.0.1:${r.port}`, secret: SECRET } });
    await connected(operator);
    await expect(operator.command({ type: 'relay.set', payload: { url: 'https://elsewhere.example' } })).rejects.toThrow(/secret again/);
    expect((await status(operator)).url).toBe(`http://127.0.0.1:${r.port}`);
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

describe('signs of life through a proxy that swallows pongs', () => {
  /** A raw node; without `pong` it never answers a ping, as one behind such a proxy looks to the relay. */
  async function rawNode(port: number, beat: boolean, pong = false): Promise<{ socket: RawSocket; route: string; streams: string[] }> {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const key = String(publicKey.export({ format: 'jwk' }).x);
    const socket = new RawSocket(`ws://127.0.0.1:${port}/node`, { autoPong: pong });
    onCleanup(() => socket.terminate());
    const streams: string[] = [];
    const route = await new Promise<string>((done, fail) => {
      socket.on('message', (data) => {
        const message = JSON.parse((data as Buffer).toString()) as { t: string; nonce?: string; route?: string; stream?: string };
        if (message.t === 'challenge') {
          const signature = sign(null, registerChallenge(String(message.nonce)), privateKey).toString('base64url');
          socket.send(JSON.stringify({ t: 'register', key, signature, secret: SECRET }));
        } else if (message.t === 'registered') done(String(message.route));
        else if (message.t === 'incoming') streams.push(String(message.stream));
      });
      socket.once('error', fail);
    });
    if (beat) {
      const timer = setInterval(() => socket.readyState === RawSocket.OPEN && socket.send(Buffer.alloc(0)), 30);
      onCleanup(() => clearInterval(timer));
    }
    return { socket, route, streams };
  }

  it('keeps a peer that answers pings or sends empty frames, drops a silent one, and passes no empty frame on', async () => {
    const started = await startRelay({ port: 0, host: '127.0.0.1', secret: SECRET, webDir: tempDir(), heartbeatMs: 100 });
    onCleanup(() => started.close());
    const silent = await rawNode(started.port, false);
    const beating = await rawNode(started.port, true);
    // An ordinary peer, answering pings and saying nothing else, stays too.
    const answering = await rawNode(started.port, false, true);
    const silentClosed = new Promise<void>((done) => silent.socket.once('close', () => done()));

    const client = new RawSocket(`ws://127.0.0.1:${started.port}/c/${beating.route}`, { autoPong: false });
    onCleanup(() => client.terminate());
    await new Promise<void>((done) => client.once('open', () => done()));
    client.send(Buffer.alloc(0));
    client.send(Buffer.from('before'));
    await waitFor(() => beating.streams.length === 1, 'the relay to announce the client');
    const accepted = new RawSocket(`ws://127.0.0.1:${started.port}/accept/${beating.streams[0]}`, { autoPong: false });
    onCleanup(() => accepted.terminate());
    const got: string[] = [];
    accepted.on('message', (data) => got.push((data as Buffer).toString()));
    await new Promise<void>((done) => accepted.once('open', () => done()));
    const beats = setInterval(() => {
      for (const socket of [client, accepted]) if (socket.readyState === RawSocket.OPEN) socket.send(Buffer.alloc(0));
    }, 30);
    onCleanup(() => clearInterval(beats));
    client.send(Buffer.from('after'));

    await silentClosed;
    await new Promise((done) => setTimeout(done, 400));
    expect(beating.socket.readyState).toBe(RawSocket.OPEN);
    expect(answering.socket.readyState).toBe(RawSocket.OPEN);
    expect(client.readyState).toBe(RawSocket.OPEN);
    expect(accepted.readyState).toBe(RawSocket.OPEN);
    expect(got).toEqual(['before', 'after']);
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

  // Finding dev servers is written for Linux and macOS; Windows lists none yet.
  it.skipIf(process.platform === 'win32')('opens a dev server for one device, and for whoever holds a share link until it is revoked', async () => {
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

describe('addresses the relay counts', () => {
  it('puts every spelling of one IPv6 /64 under one key, and mapped IPv4 under its own', () => {
    const key = addressKey('2001:db8:1:2::1');
    for (const spelling of ['2001:0db8:0001:0002:0000:0000:0000:0001', '2001:db8:1:2:ffff::9', '[2001:DB8:1:2::abcd]', '2001:db8:1:2:0:0:0:7%eth0']) expect(addressKey(spelling)).toBe(key);
    expect(addressKey('2001:db8:1:3::1')).not.toBe(key);
    expect(addressKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(addressKey('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(addressKey('203.0.113.9')).toBe('203.0.113.9');
  });
});

describe('relay previews, kept in check', () => {
  const reply = () => {
    const out = { status: 0, headers: {} as Record<string, unknown>, done: null as null | Promise<void> };
    let finish!: () => void;
    out.done = new Promise<void>((r) => (finish = r));
    const body = new Writable({ write: (_c, _e, cb) => cb(), final: (cb) => (finish(), cb()) });
    return { out, reply: { head: (status: number, headers: Record<string, unknown>) => ((out.status = status), (out.headers = headers)), body } };
  };
  const ask = async (previews: RelayPreviews, url: string, cookie?: string) => {
    const link = new URL(url);
    const r = reply();
    const body = new PassThrough();
    body.end();
    previews.handle({ method: 'GET', url: `${link.pathname}${link.search}`, headers: { host: link.host, ...(cookie ? { cookie } : {}) }, body }, r.reply);
    await r.out.done;
    return r.out;
  };
  const target = { port: 41_234, process: 'vite', blocked: null } as unknown as Parameters<RelayPreviews['open']>[0];
  const ROUTE = 'AAAAAAAAAAAAAAAAAAAAAA';

  it('stops a preview once its port is no longer a project dev server, and on Stop', async () => {
    let clock = 1_000_000;
    let allowed = true;
    const previews = new RelayPreviews(() => Promise.resolve(allowed), () => clock);
    const { url } = previews.open(target, 'phone', 'https://relay.example.org', ROUTE);
    const first = await ask(previews, url);
    expect(first.status).toBe(303);
    const cookie = String(first.headers['set-cookie']).split(';')[0]!;
    allowed = false;
    clock += 10_000;
    expect((await ask(previews, new URL('/', url).toString(), cookie)).status).toBe(410);
    // Gone for good: the port being fine again does not bring the old links back.
    allowed = true;
    expect((await ask(previews, new URL('/', url).toString(), cookie)).status).toBe(404);

    const again = previews.open(target, 'phone', 'https://relay.example.org', ROUTE);
    expect((await ask(previews, again.url)).status).toBe(303);
    previews.closePort(target.port);
    expect((await ask(previews, new URL('/', again.url).toString())).status).toBe(404);
  });

  it('does not let a request in when Stop comes while the port is being checked', async () => {
    let clock = 1_000_000;
    let release!: (ok: boolean) => void;
    const previews = new RelayPreviews(() => new Promise<boolean>((r) => (release = r)), () => clock);
    const { url } = previews.open(target, 'phone', 'https://relay.example.org', ROUTE);
    clock += 10_000;
    const pending = ask(previews, url);
    previews.closePort(target.port);
    release(true);
    expect((await pending).status).toBe(404);
  });

  it('keeps at most 64 browsers per share link, the newest', async () => {
    const previews = new RelayPreviews();
    const share = previews.share(target, 15, 'https://relay.example.org', ROUTE, 'laptop');
    const cookies: string[] = [];
    for (let i = 0; i < 70; i += 1) cookies.push(String((await ask(previews, share.url)).headers['set-cookie']).split(';')[0]!);
    const page = new URL('/', share.url).toString();
    expect((await ask(previews, page, cookies[0])).status).toBe(403);
    expect(previews.shares('https://relay.example.org', ROUTE)[0]!.opens).toBe(70);
    // Revoking the device that made the link ends it, and every browser it let in.
    const newest = cookies.at(-1)!;
    expect((await ask(previews, page, newest)).status).not.toBe(403);
    previews.revoke('laptop');
    expect(previews.shares('https://relay.example.org', ROUTE)).toEqual([]);
    expect((await ask(previews, share.url)).status).toBe(404);
  });
});
