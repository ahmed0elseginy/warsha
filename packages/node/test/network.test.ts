import { X509Certificate } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { connect } from 'node:tls';
import { describe, expect, it } from 'vitest';
import { ensureTls, isPrivateIpv4 } from '../src/network/tls.js';
import { onCleanup, tempDir, waitFor } from './helpers.js';
import { generateKeyPair, nodeUrl, NodeClient } from '@warsha/client-runtime';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect as netConnect } from 'node:net';
import { WebSocket as RawSocket } from 'ws';
import { readLocalIdentity } from '../src/localClient.js';
import { startNode, type RunningNode } from '../src/node.js';

function handshake(port: number, ca: string, host: string): Promise<{ authorized: boolean; error: string | null }> {
  return new Promise((done) => {
    const socket = connect({ host: '127.0.0.1', port, ca, servername: host === '127.0.0.1' ? undefined : host, checkServerIdentity: () => undefined }, () => {
      done({ authorized: socket.authorized, error: socket.authorizationError ? String(socket.authorizationError) : null });
      socket.end();
    });
    socket.on('error', (error: Error) => done({ authorized: false, error: error.message }));
  });
}

describe('the node certificate authority', () => {
  it('knows which addresses are private', () => {
    for (const ip of ['10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.20', '127.0.0.1', '169.254.3.4']) expect(isPrivateIpv4(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '172.32.0.1', '192.169.0.1', '1.2.3', 'x.1.2.3']) expect(isPrivateIpv4(ip), ip).toBe(false);
  });

  it('is made once, kept private, and vouches only for private names', async () => {
    const dir = tempDir();
    const first = await ensureTls(dir, ['192.168.1.20']);
    const again = await ensureTls(dir, ['192.168.1.20']);
    expect(again.caFingerprint).toBe(first.caFingerprint);
    expect(again.cert).toBe(first.cert);
    expect(first.caFingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    for (const file of ['ca.key', 'server.key']) expect(statSync(join(dir, 'tls', file)).mode & 0o077, file).toBe(0);

    const ca = new X509Certificate(first.caPem);
    expect(ca.ca).toBe(true);
    expect(readFileSync(join(dir, 'tls', 'ca.crt'), 'utf8')).toBe(first.caPem);
    const leaf = new X509Certificate(first.cert);
    expect(leaf.verify(ca.publicKey)).toBe(true);
    expect(leaf.checkIP('192.168.1.20')).toBe('192.168.1.20');
    expect(leaf.checkIP('127.0.0.1')).toBe('127.0.0.1');
    expect(leaf.checkHost('localhost')).toBe('localhost');
    expect(leaf.checkIP('8.8.8.8')).toBeUndefined();
  });

  it('makes a new server certificate when the addresses change, under the same authority', async () => {
    const dir = tempDir();
    const first = await ensureTls(dir, ['192.168.1.20']);
    const moved = await ensureTls(dir, ['10.0.0.7']);
    expect(moved.caFingerprint).toBe(first.caFingerprint);
    expect(moved.cert).not.toBe(first.cert);
    expect(new X509Certificate(moved.cert).checkIP('10.0.0.7')).toBe('10.0.0.7');
  });

  it('gives a certificate a TLS client trusts with the authority, and only with it', async () => {
    const dir = tempDir();
    const tls = await ensureTls(dir, []);
    const server = createServer({ key: tls.key, cert: tls.cert }, (_req, res) => res.end('ok'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    try {
      expect(await handshake(port, tls.caPem, '127.0.0.1')).toEqual({ authorized: true, error: null });
      const stranger = await ensureTls(tempDir(), []);
      expect((await handshake(port, stranger.caPem, '127.0.0.1')).authorized).toBe(false);
    } finally {
      server.close();
    }
  });

  it('cannot vouch for a public address, even when asked to', async () => {
    const tls = await ensureTls(tempDir(), ['8.8.8.8']);
    const server = createServer({ key: tls.key, cert: tls.cert }, (_req, res) => res.end('ok'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    try {
      const result = await handshake(port, tls.caPem, '127.0.0.1');
      expect(result.authorized).toBe(false);
      expect(result.error).toMatch(/subtree|name constraint/i);
    } finally {
      server.close();
    }
  });
});

// ---- The network port, end to end ------------------------------------------------------


interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

function fetchOn(secure: boolean, port: number, path: string, options: { ca?: string; host?: string } = {}): Promise<Reply> {
  return new Promise((done, fail) => {
    const req = (secure ? httpsRequest : httpRequest)(
      { host: '127.0.0.1', port, path, ca: options.ca, servername: '', checkServerIdentity: (_h: string, cert: { subjectaltname?: string }) => (cert.subjectaltname?.includes('IP Address:127.0.0.1') ? undefined : new Error('wrong certificate')), headers: { host: options.host ?? `127.0.0.1:${port}` } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => done({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    req.on('error', fail);
    req.end();
  });
}

async function lanNode(): Promise<{ node: RunningNode; operator: NodeClient }> {
  const node = await startNode({ dataDir: tempDir(), port: 0, networkPort: 0, addresses: () => [] });
  onCleanup(() => node.stop());
  const identity = readLocalIdentity(node.core.dataDir);
  if (!identity) throw new Error('no local identity');
  const operator = new NodeClient({ url: nodeUrl('127.0.0.1', node.port), identity, reconnect: { minMs: 20, maxMs: 100 } });
  onCleanup(() => operator.close());
  operator.connect();
  await operator.whenReady();
  return { node, operator };
}

async function networkOf(operator: NodeClient) {
  return (await operator.query('node.network', {})) as { lan: boolean; running: boolean; port: number | null; caFingerprint: string | null; caName: string | null };
}

async function turnOn(operator: NodeClient) {
  await operator.command({ type: 'network.set', payload: { lan: true } });
  let status = await networkOf(operator);
  for (let i = 0; i < 100 && !status.running; i += 1) {
    await new Promise((r) => setTimeout(r, 20));
    status = await networkOf(operator);
  }
  return status;
}

describe('reaching the node from the same network', () => {
  it('is off until the owner turns it on', async () => {
    const { node, operator } = await lanNode();
    expect(node.core.nodeState().network).toEqual({ lan: false });
    expect(await networkOf(operator)).toMatchObject({ lan: false, running: false, port: null });
  });

  it('serves the app over HTTPS and pairs a phone over a secure WebSocket', async () => {
    const { node, operator } = await lanNode();
    const status = await turnOn(operator);
    expect(status).toMatchObject({ lan: true, running: true });
    const port = status.port!;
    const ca = readFileSync(join(node.core.dataDir, 'tls', 'ca.crt'), 'utf8');
    expect(status.caFingerprint).toMatch(/^[0-9A-F:]+$/);

    const page = await fetchOn(true, port, '/', { ca });
    expect(page.status).toBe(200);
    expect(String(page.headers['content-security-policy'])).toContain(`wss://127.0.0.1:${port}`);

    const { code } = await operator.command({ type: 'pairing.createCode', payload: { scope: 'answer' } });
    const keys = await generateKeyPair();
    const ws = new RawSocket(`wss://127.0.0.1:${port}/ws`, { ca, origin: `https://127.0.0.1:${port}` });
    onCleanup(() => ws.terminate());
    const messages: Array<{ t: string; scope?: string }> = [];
    ws.on('message', (data: Buffer) => messages.push(JSON.parse(data.toString('utf8')) as { t: string }));
    await waitFor(() => messages.some((m) => m.t === 'hello'), 'hello');
    ws.send(JSON.stringify({ t: 'pair', code, publicKey: keys.publicKey, deviceName: 'Phone' }));
    await waitFor(() => messages.some((m) => m.t === 'paired'), 'paired');
    expect(messages.find((m) => m.t === 'paired')?.scope).toBe('answer');
  });

  it('refuses another site, a foreign host name, and the agents tool server', async () => {
    const { node, operator } = await lanNode();
    const { port } = await turnOn(operator);
    const ca = readFileSync(join(node.core.dataDir, 'tls', 'ca.crt'), 'utf8');
    expect((await fetchOn(true, port!, '/', { ca, host: 'evil.example' })).status).toBe(403);
    expect((await fetchOn(true, port!, '/tools', { ca })).status).not.toBe(200);
    const refused = await new Promise<boolean>((done) => {
      const ws = new RawSocket(`wss://127.0.0.1:${port}/ws`, { ca, origin: 'https://evil.example' });
      ws.on('unexpected-response', () => done(true));
      ws.on('open', () => done(false));
      ws.on('error', () => done(true));
    });
    expect(refused).toBe(true);
  });

  it('helps a phone trust it over plain HTTP, and offers nothing else there', async () => {
    const { node, operator } = await lanNode();
    const { port, caFingerprint } = await turnOn(operator);
    const setup = await fetchOn(false, port!, '/setup');
    expect(setup.status).toBe(200);
    expect(setup.body.toString()).toContain(caFingerprint!);
    const der = await fetchOn(false, port!, '/warsha.crt');
    expect(der.body.equals(new X509Certificate(readFileSync(join(node.core.dataDir, 'tls', 'ca.crt'))).raw)).toBe(true);
    const profile = await fetchOn(false, port!, '/warsha.mobileconfig');
    expect(profile.headers['content-type']).toBe('application/x-apple-aspen-config');
    expect(profile.body.toString()).toContain('com.apple.security.root');
    // The app and its data are never served without TLS.
    for (const path of ['/', '/index.html', '/ws', '/tools']) {
      const reply = await fetchOn(false, port!, path);
      expect(reply.status, path).toBe(302);
      expect(reply.headers.location).toBe('/setup');
    }
    expect((await fetchOn(false, port!, '/setup', { host: 'evil.example' })).status).toBe(403);
    // A phone that trusts the node can load the probe over HTTPS.
    const ca = readFileSync(join(node.core.dataDir, 'tls', 'ca.crt'), 'utf8');
    expect((await fetchOn(true, port!, '/trusted.svg', { ca })).status).toBe(200);
  });

  it('closes the port and drops network connections when turned off', async () => {
    const { node, operator } = await lanNode();
    const { port } = await turnOn(operator);
    const ca = readFileSync(join(node.core.dataDir, 'tls', 'ca.crt'), 'utf8');
    const ws = new RawSocket(`wss://127.0.0.1:${port}/ws`, { ca, origin: `https://127.0.0.1:${port}` });
    let closed = false;
    ws.on('close', () => (closed = true));
    ws.on('error', () => undefined);
    await new Promise((r) => ws.on('open', r));

    await operator.command({ type: 'network.set', payload: { lan: false } });
    await waitFor(() => closed, 'the network connection to close');
    const reachable = await new Promise<boolean>((done) => {
      const socket = netConnect(port!, '127.0.0.1', () => {
        socket.destroy();
        done(true);
      });
      socket.on('error', () => done(false));
    });
    expect(reachable).toBe(false);
    expect(await networkOf(operator)).toMatchObject({ lan: false, running: false });
    // The main port on this machine is untouched.
    expect((await operator.query('node.network', {})) !== null).toBe(true);
  });

  it('opens the port again after a restart, as the owner left it', async () => {
    const dataDir = tempDir();
    const first = await startNode({ dataDir, port: 0, networkPort: 0, addresses: () => [] });
    const identity = readLocalIdentity(dataDir)!;
    const client = new NodeClient({ url: nodeUrl('127.0.0.1', first.port), identity, reconnect: { minMs: 20, maxMs: 100 } });
    client.connect();
    await client.whenReady();
    await client.command({ type: 'network.set', payload: { lan: true } });
    client.close();
    await first.stop();

    const second = await startNode({ dataDir, port: 0, networkPort: 0, addresses: () => [] });
    onCleanup(() => second.stop());
    await waitFor(() => second.core.networkStatus().running, 'the network port to open again');
  });
});
