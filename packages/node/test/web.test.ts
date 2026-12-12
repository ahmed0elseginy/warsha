import { mkdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startNode } from '../src/index.js';
import { onCleanup, tempDir } from './helpers.js';

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function get(port: number, path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let body = '';
      res.on('data', (chunk: Buffer) => (body += chunk.toString()));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function nodeWithApp(build = true) {
  const webDir = join(tempDir(), 'web');
  mkdirSync(join(webDir, 'assets'), { recursive: true });
  if (build) {
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>Warsha</title>');
    writeFileSync(join(webDir, 'assets', 'app-abc123.js'), 'console.log(1)');
  }
  writeFileSync(join(webDir, '..', 'secret.txt'), 'not part of the app');
  const node = await startNode({ dataDir: tempDir(), port: 0, webDir });
  onCleanup(() => node.stop());
  return node.port;
}

describe('the web app files', () => {
  it('serves the page and its assets with a policy that allows only its own files', async () => {
    const port = await nodeWithApp();
    const page = await get(port, '/');
    expect(page.status).toBe(200);
    expect(page.body).toContain('<title>Warsha</title>');
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(page.headers['cache-control']).toBe('no-cache');
    const policy = String(page.headers['content-security-policy']);
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("script-src 'self'");
    expect(policy).toContain(`connect-src 'self' ws://127.0.0.1:${port}`);
    expect(policy).toContain("frame-ancestors 'none'");
    expect(page.headers['x-content-type-options']).toBe('nosniff');

    const asset = await get(port, '/assets/app-abc123.js');
    expect(asset.status).toBe(200);
    expect(asset.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(asset.headers['cache-control']).toContain('immutable');
  });

  it('gives nothing outside the app folder', async () => {
    const port = await nodeWithApp();
    for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/assets/../../secret.txt', '/assets', '/nothing.js', '/%00', '/%zz']) {
      const reply = await get(port, path);
      expect([400, 404], path).toContain(reply.status);
      expect(reply.body, path).not.toContain('not part of the app');
    }
  });

  it('refuses a request made under another host name, and anything but reading', async () => {
    const port = await nodeWithApp();
    expect((await get(port, '/', { host: 'evil.example' })).status).toBe(403);
    expect((await get(port, '/', {}, 'POST')).status).toBe(405);
    expect((await get(port, '/', {}, 'HEAD')).body).toBe('');
  });

  it('says so in plain words when the app has not been built', async () => {
    const port = await nodeWithApp(false);
    const reply = await get(port, '/');
    expect(reply.status).toBe(404);
    expect(reply.body).toContain('npm run build');
  });
});
