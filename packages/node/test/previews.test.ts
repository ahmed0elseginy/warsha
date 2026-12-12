import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Previews } from '../src/previews.js';
import { tempDir } from './helpers.js';
import { openWorkshop, type Workshop } from './workshop.js';

const OWNER = { id: 'owner', scope: 'operate' as const };

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function get(port: number, path: string, headers: Record<string, string> = {}): Promise<Reply> {
  return new Promise((done, fail) => {
    request({ host: '127.0.0.1', port, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => done({ status: res.statusCode ?? 0, headers: res.headers, body }));
    })
      .on('error', fail)
      .end();
  });
}

async function preview(w: Workshop, taskId: string) {
  const result = await w.node.core.query(OWNER, 'task.preview', { projectId: w.projectId, taskId });
  if (!result.ok) throw new Error(result.message);
  return result.data as { available: boolean; note: string | null; url: string | null; pages: string[] };
}

async function builtTask(): Promise<{ w: Workshop; taskId: string; folder: string }> {
  const w = await openWorkshop({ staffed: true });
  const { taskId } = w.run({ type: 'task.create', payload: { projectId: w.projectId, title: 'Profile page', description: '', start: true } });
  await w.settled();
  const folder = w.state().tasks[0]?.workspace.path ?? '';
  return { w, taskId, folder };
}

describe('previews of a task folder', () => {
  it('says so when the folder has no page yet', async () => {
    const { w, taskId } = await builtTask();
    const result = await preview(w, taskId);
    expect(result).toMatchObject({ available: false, url: null });
    expect(result.note).toContain('no HTML page');
  });

  it('lists the pages, front page first, and serves them under a locked-down policy', async () => {
    const { w, taskId, folder } = await builtTask();
    mkdirSync(join(folder, 'about'));
    writeFileSync(join(folder, 'about', 'team.html'), '<p>Team</p>');
    writeFileSync(join(folder, 'index.html'), '<link rel="stylesheet" href="style.css"><h1>Sara</h1>');
    writeFileSync(join(folder, 'style.css'), 'h1 { color: teal }');
    const result = await preview(w, taskId);
    expect(result.pages).toEqual(['index.html', 'about/team.html']);
    const url = result.url ?? '';
    expect(url).toMatch(/^\/preview\/[\w-]{32}\/$/);

    const page = await get(w.node.port, url);
    expect(page.status).toBe(200);
    expect(page.body).toContain('<h1>Sara</h1>');
    expect(page.headers['content-type']).toContain('text/html');
    const policy = String(page.headers['content-security-policy']);
    // Its own origin, no other address, framed only by the app.
    expect(policy).toContain('sandbox allow-scripts');
    expect(policy).not.toContain('allow-same-origin');
    expect(policy).toContain("frame-ancestors 'self'");
    expect(policy).toContain("default-src 'self'");

    // What the page loads comes from a sandboxed origin, so it says "Origin: null".
    const css = await get(w.node.port, `${url}style.css`, { origin: 'null' });
    expect(css).toMatchObject({ status: 200, body: 'h1 { color: teal }' });
    expect((await get(w.node.port, `${url}about/team.html`)).body).toBe('<p>Team</p>');
  });

  it('never serves hidden files, places outside the folder, or other sites', async () => {
    const { w, taskId, folder } = await builtTask();
    writeFileSync(join(folder, 'index.html'), '<h1>Hi</h1>');
    writeFileSync(join(folder, '.env'), 'SECRET=1');
    const outside = tempDir();
    writeFileSync(join(outside, 'secret.txt'), 'outside');
    symlinkSync(outside, join(folder, 'linked'));
    const url = (await preview(w, taskId)).url ?? '';

    writeFileSync(join(folder, 'notes.sqlite'), 'db');
    // A link with an innocent name that points at a hidden file in the folder.
    symlinkSync(join(folder, '.env'), join(folder, 'env.txt'));
    for (const path of ['notes.sqlite', 'env.txt', '.env', '.git/HEAD', '..%2F..%2F..%2Fetc%2Fpasswd', '%2e%2e/%2e%2e/README.md', 'linked/secret.txt']) {
      expect((await get(w.node.port, `${url}${path}`)).status, path).toBe(404);
    }
    expect((await get(w.node.port, '/preview/not-a-token/index.html')).status).toBe(404);
    // Another site's page, or a name that only points here, gets nothing.
    expect((await get(w.node.port, url, { origin: 'http://evil.example' })).status).toBe(403);
    expect((await get(w.node.port, url, { host: 'evil.example' })).status).toBe(403);
  });

  it('lets a link expire after an hour', () => {
    let now = 0;
    const previews = new Previews(() => now);
    const folder = tempDir();
    writeFileSync(join(folder, 'index.html'), 'x');
    const link = previews.open(folder, 'owner');
    expect(link.expiresAt).toBe(new Date(60 * 60 * 1000).toISOString());
    now = 60 * 60 * 1000 + 1;
    let status = 0;
    previews.serve({ method: 'GET', url: `${link.path}index.html` } as never, {
      writeHead(code: number) {
        status = code;
        return { end: () => undefined };
      },
    } as never);
    expect(status).toBe(404);
  });

  it('ends the links a device opened when its access is revoked', () => {
    const previews = new Previews();
    const folder = tempDir();
    writeFileSync(join(folder, 'index.html'), 'x');
    const mine = previews.open(folder, 'phone');
    const theirs = previews.open(folder, 'laptop');
    previews.revoke('phone');
    const statusOf = (path: string): number => {
      let status = 0;
      previews.serve({ method: 'GET', url: `${path}index.html` } as never, {
        writeHead(code: number) {
          status = code;
          return { end: () => undefined };
        },
        on: () => undefined,
        once: () => undefined,
        emit: () => undefined,
        end: () => undefined,
        write: () => true,
      } as never);
      return status;
    };
    expect(statusOf(mine.path)).toBe(404);
    expect(statusOf(theirs.path)).toBe(200);
  });
});
