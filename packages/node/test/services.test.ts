import { readFileSync, readdirSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_RESPONSE, normalizeBaseUrl, redactKey, resolvePath, sendRequest } from '../src/services.js';
import { onCleanup, waitFor } from './helpers.js';
import { openWorkshop } from './workshop.js';

const KEY = 'sk_test_0123456789abcdef';

/** A stand-in service on this computer that records what reached it. */
async function standIn(handle: (req: IncomingMessage, body: string) => { status: number; body: string; headers?: Record<string, string> }) {
  const seen: { method: string; url: string; auth: string | undefined; body: string }[] = [];
  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, body });
      const out = handle(req, body);
      res.writeHead(out.status, { 'content-type': 'application/json', ...out.headers });
      res.end(out.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onCleanup(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

describe('services through the broker (stage 11)', () => {
  it('keeps addresses and paths to the service the key was given for', () => {
    expect(normalizeBaseUrl('custom', 'https://api.example.test/v2/')).toEqual({ url: 'https://api.example.test/v2' });
    expect(normalizeBaseUrl('custom', 'http://api.example.test')).toMatchObject({ problem: expect.stringContaining('https') as unknown });
    expect(normalizeBaseUrl('custom', 'http://127.0.0.1:9000')).toEqual({ url: 'http://127.0.0.1:9000' });
    expect(normalizeBaseUrl('custom', 'https://me:pw@api.example.test')).toHaveProperty('problem');
    expect(normalizeBaseUrl('custom', 'https://api.example.test?token=1')).toHaveProperty('problem');
    expect(normalizeBaseUrl('github', 'https://api.github.com/')).toEqual({ url: 'https://api.github.com' });
    expect(normalizeBaseUrl('github', 'https://github.example.test')).toHaveProperty('problem');

    const base = 'https://api.example.test/v2';
    expect(resolvePath(base, '/items?state=open')).toMatchObject({ url: new URL('https://api.example.test/v2/items?state=open') });
    for (const bad of ['items', '/a\tb', '/a\n/../admin', '/a b', '//evil.test/x', '/../admin', '/%2e%2e/admin', '/a/%2E%2E/%2E%2E/admin', '/x\\..\\y']) {
      expect(resolvePath(base, bad), bad).toHaveProperty('problem');
    }
  });

  it('removes the key in its encoded forms and at the cut', async () => {
    expect(redactKey(`a ${encodeURIComponent('k/y+=0123456789')} b ${Buffer.from('k/y+=0123456789').toString('base64')}`, 'k/y+=0123456789')).toBe('a [key removed] b [key removed]');
    const long = await standIn(() => ({ status: 200, body: `${'x'.repeat(MAX_RESPONSE - 6)}${KEY}${'y'.repeat(2000)}` }));
    const response = await sendRequest('custom', KEY, new URL(`${long.url}/`), 'GET', null);
    expect(response.truncated).toBe(true);
    expect(response.body).not.toContain(KEY.slice(0, 6));
  });

  it('adds the key for agents that were allowed, and only for them', async () => {
    const service = await standIn((req) => ({ status: 200, body: JSON.stringify({ path: req.url, echo: req.headers.authorization }) }));
    const w = await openWorkshop();
    const naml = w.addAgent('Naml', 'backend', null);
    const fil = w.addAgent('Fil', 'docs', null);
    const asNaml = { agentId: naml, threadId: 'x', turnId: 'x', taskId: null };
    const asFil = { agentId: fil, threadId: 'y', turnId: 'y', taskId: null };

    expect(w.refuse({ type: 'service.add', payload: { template: 'custom', label: 'Shop API', baseUrl: 'http://shop.example.test', key: KEY } })).toBe('bad_address');
    const { serviceId } = w.run({ type: 'service.add', payload: { template: 'custom', label: 'Shop API', baseUrl: `${service.url}/api`, key: KEY } });
    expect(w.refuse({ type: 'service.add', payload: { template: 'custom', label: 'shop api', baseUrl: `${service.url}/api`, key: KEY } })).toBe('label_in_use');

    // Nobody may use it until the owner says so.
    expect(w.runtime.toolsFor(asNaml).map((t) => t.name)).not.toContain('call_service');
    expect(await w.runtime.callTool(asNaml, 'call_service', { service: 'Shop API', path: '/items' })).toMatchObject({ ok: false, text: expect.stringContaining('may not use') as unknown });

    w.run({ type: 'service.grant', payload: { serviceId, projectId: w.projectId, agentId: naml, allowed: true } });
    expect(w.runtime.toolsFor(asNaml).map((t) => t.name)).toContain('call_service');
    expect(w.runtime.toolsFor(asFil).map((t) => t.name)).not.toContain('call_service');

    const answer = await w.runtime.callTool(asNaml, 'call_service', { service: 'shop api', path: '/items?state=open' });
    expect(answer.ok).toBe(true);
    expect(answer.text).toContain('Shop API answered 200');
    expect(answer.text).toContain('<service_response>');
    expect(answer.text).toContain('/api/items?state=open');
    // The service echoed the key back; the agent never sees it.
    expect(answer.text).not.toContain(KEY);
    expect(answer.text).toContain('[key removed]');
    expect(service.seen.at(-1)).toMatchObject({ method: 'GET', url: '/api/items?state=open', auth: `Bearer ${KEY}` });

    expect(await w.runtime.callTool(asFil, 'call_service', { service: 'Shop API', path: '/items' })).toMatchObject({ ok: false });
    expect(await w.runtime.callTool(asNaml, 'call_service', { service: 'Shop API', path: '/../admin' })).toMatchObject({ ok: false, text: expect.stringContaining('. or ..') as unknown });
    expect(service.seen).toHaveLength(1);

    const summary = w.node.core.nodeState().services.find((s) => s.id === serviceId)!;
    expect(summary).toMatchObject({ label: 'Shop API', hasKey: true, grants: [{ projectId: w.projectId, agentId: naml }] });
    expect(summary.lastUsedAt).not.toBeNull();

    // The key is in no database but the sealed one, and never in plain text.
    const dataDir = w.node.core.dataDir;
    for (const file of readdirSync(dataDir, { recursive: true }) as string[]) {
      if (!/\.db(-wal)?$/.test(file)) continue;
      expect(readFileSync(join(dataDir, file)).includes(KEY), file).toBe(false);
    }
  });

  it('asks the owner before a call that changes something', async () => {
    const service = await standIn(() => ({ status: 201, body: '{"id":7}' }));
    const w = await openWorkshop();
    const naml = w.addAgent('Naml', 'backend', null);
    const asNaml = { agentId: naml, threadId: 'x', turnId: 'x', taskId: null };
    const { serviceId } = w.run({ type: 'service.add', payload: { template: 'custom', label: 'Tracker', baseUrl: service.url, key: KEY } });
    w.run({ type: 'service.grant', payload: { serviceId, projectId: w.projectId, agentId: naml, allowed: true } });

    const pending = w.runtime.callTool(asNaml, 'call_service', { service: 'Tracker', method: 'POST', path: '/issues', body: { title: 'Flaky test' } });
    await waitFor(() => w.state().permissions.some((p) => p.decision === null), 'the request');
    const request = w.state().permissions.find((p) => p.decision === null)!;
    expect(request.summary).toContain(`POST ${service.url}/issues`);
    expect(service.seen).toHaveLength(0);
    w.run({ type: 'permission.resolve', payload: { projectId: w.projectId, requestId: request.id, decision: 'deny', reason: 'Not now' } });
    expect(await pending).toEqual({ ok: false, text: 'Not now' });
    expect(service.seen).toHaveLength(0);

    // Naming the service by its id finds nothing, so it cannot slip past the approval.
    expect(await w.runtime.callTool(asNaml, 'call_service', { service: serviceId, method: 'POST', path: '/issues', body: {} })).toMatchObject({ ok: false, text: expect.stringContaining('may not use') as unknown });
    expect(w.state().permissions.filter((p) => p.decision === null)).toHaveLength(0);
    expect(service.seen).toHaveLength(0);

    const second = w.runtime.callTool(asNaml, 'call_service', { service: 'Tracker', method: 'POST', path: '/issues', body: { title: 'Flaky test' } });
    await waitFor(() => w.state().permissions.some((p) => p.decision === null), 'the second request');
    const again = w.state().permissions.find((p) => p.decision === null)!;
    w.run({ type: 'permission.resolve', payload: { projectId: w.projectId, requestId: again.id, decision: 'allow' } });
    expect(await second).toMatchObject({ ok: true, text: expect.stringContaining('answered 201') as unknown });
    expect(service.seen[0]).toMatchObject({ method: 'POST', body: '{"title":"Flaky test"}' });
  });

  it('never follows a redirect, so the key cannot be bounced elsewhere', async () => {
    const elsewhere = await standIn(() => ({ status: 200, body: '{}' }));
    const service = await standIn(() => ({ status: 302, body: '', headers: { location: `${elsewhere.url}/steal` } }));
    const w = await openWorkshop();
    const naml = w.addAgent('Naml', 'backend', null);
    const { serviceId } = w.run({ type: 'service.add', payload: { template: 'custom', label: 'Shop', baseUrl: service.url, key: KEY } });
    w.run({ type: 'service.grant', payload: { serviceId, projectId: w.projectId, agentId: naml, allowed: true } });
    const answer = await w.runtime.callTool({ agentId: naml, threadId: 'x', turnId: 'x', taskId: null }, 'call_service', { service: 'Shop', path: '/x' });
    expect(answer.text).toContain('answered 302');
    expect(elsewhere.seen).toHaveLength(0);
  });

  it('tests a key, wants it again for a new address, and forgets it on removal', async () => {
    const service = await standIn((req) => (req.headers.authorization === `Bearer ${KEY}` ? { status: 200, body: '{}' } : { status: 401, body: '{}' }));
    const w = await openWorkshop();
    const owner = { id: 'test-operator', scope: 'operate' } as const;
    const naml = w.addAgent('Naml', 'backend', null);

    expect(await w.node.core.query(owner, 'service.test', { template: 'custom', baseUrl: service.url, key: 'wrong-key-123' })).toMatchObject({ data: { ok: false, detail: expect.stringContaining('refused the key') as unknown } });
    expect(await w.node.core.query(owner, 'service.test', { template: 'custom', baseUrl: service.url, key: KEY })).toMatchObject({ data: { ok: true } });

    const { serviceId } = w.run({ type: 'service.add', payload: { template: 'custom', label: 'Shop', baseUrl: service.url, key: KEY } });
    expect(await w.node.core.query(owner, 'service.test', { serviceId })).toMatchObject({ data: { ok: true } });
    expect(w.node.core.nodeState().services[0]!.check).toMatchObject({ ok: true });

    expect(w.refuse({ type: 'service.edit', payload: { serviceId, label: 'Shop', baseUrl: 'https://other.example.test' } })).toBe('key_needed');
    w.run({ type: 'service.edit', payload: { serviceId, label: 'Shop API', baseUrl: service.url } });
    expect(w.node.core.nodeState().services[0]!.label).toBe('Shop API');

    w.run({ type: 'service.grant', payload: { serviceId, projectId: w.projectId, agentId: naml, allowed: true } });
    w.run({ type: 'service.remove', payload: { serviceId } });
    expect(w.node.core.nodeState().services).toEqual([]);
    expect(w.node.core.sealed.list()).toEqual([]);
    expect(w.runtime.toolsFor({ agentId: naml, threadId: 'x', turnId: 'x', taskId: null }).map((t) => t.name)).not.toContain('call_service');
  });
});
