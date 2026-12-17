import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isHidden } from '../src/fileView.js';
import { tempDir } from './helpers.js';
import { openWorkshop, sh } from './workshop.js';

const viewer = { id: 'test-viewer', scope: 'view' } as const;

describe('the files view', () => {
  it('lists the project folder and reads its files, but never a secret or anything outside', async () => {
    const w = await openWorkshop();
    mkdirSync(join(w.projectPath, 'src'));
    writeFileSync(join(w.projectPath, 'src', 'cart.ts'), 'export const total = 1;\n');
    writeFileSync(join(w.projectPath, '.env'), 'STRIPE_KEY=sk_live_123\n');
    writeFileSync(join(w.projectPath, '.gitignore'), 'dist/\n');
    mkdirSync(join(w.projectPath, 'dist'));
    writeFileSync(join(w.projectPath, 'dist', 'out.js'), 'built');
    writeFileSync(join(w.projectPath, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1]));
    const outside = join(tempDir(), 'private.txt');
    writeFileSync(outside, 'not yours');
    symlinkSync(outside, join(w.projectPath, 'link.txt'));

    const list = await w.node.core.query(viewer, 'files.list', { projectId: w.projectId });
    expect(list).toMatchObject({ ok: true, data: { available: true, label: 'main', truncated: false } });
    const files = (list as { data: { files: { path: string; hidden: boolean }[] } }).data.files;
    expect(files.map((f) => f.path)).toEqual(['.env', '.gitignore', 'README.md', 'link.txt', 'logo.png', 'src/cart.ts']);
    expect(files.find((f) => f.path === '.env')?.hidden).toBe(true);

    const read = (path: string) => w.node.core.query(viewer, 'files.read', { projectId: w.projectId, path });
    expect(await read('src/cart.ts')).toMatchObject({ data: { available: true, text: 'export const total = 1;\n', truncated: false } });
    expect(await read('.env')).toMatchObject({ data: { available: false, text: '', note: expect.stringMatching(/keys or passwords/) as unknown } });
    expect(await read('link.txt')).toMatchObject({ data: { available: false, text: '' } });
    expect(await read('../README.md')).toMatchObject({ data: { available: false } });
    expect(await read('src/../.env')).toMatchObject({ data: { available: false } });
    expect(await read('.git/config')).toMatchObject({ data: { available: false } });
    expect(await read('logo.png')).toMatchObject({ data: { available: false, note: 'This is not a text file.' } });
    // A file Git ignores is not listed, so it cannot be read by name either.
    expect(await read('dist/out.js')).toMatchObject({ data: { available: false, text: '' } });
    // Nor can .git be reached through a link, or with another case.
    symlinkSync('.git/config', join(w.projectPath, 'cfg.txt'));
    expect(await read('cfg.txt')).toMatchObject({ data: { available: false, text: '' } });
    expect(await read('.GIT/config')).toMatchObject({ data: { available: false, text: '' } });
  });

  it('reads a task\'s own copy, with the files its agent added', async () => {
    const w = await openWorkshop({ staffed: true });
    const task = w.run({ type: 'task.create', payload: { projectId: w.projectId, title: 'Add prices', start: true } });
    await w.settled();
    const copy = w.state().tasks.find((t) => t.id === task.taskId)?.workspace.path ?? '';
    expect(copy).not.toBe('');
    writeFileSync(join(copy, 'prices.ts'), 'export const egp = 50;\n');

    const list = await w.node.core.query(viewer, 'files.list', { projectId: w.projectId, taskId: task.taskId });
    expect(list).toMatchObject({ data: { available: true, label: task.key } });
    expect((list as { data: { files: { path: string }[] } }).data.files.map((f) => f.path)).toContain('prices.ts');
    expect(await w.node.core.query(viewer, 'files.read', { projectId: w.projectId, taskId: task.taskId, path: 'prices.ts' })).toMatchObject({
      data: { available: true, text: 'export const egp = 50;\n' },
    });
    // The project folder does not have it.
    expect(await w.node.core.query(viewer, 'files.read', { projectId: w.projectId, path: 'prices.ts' })).toMatchObject({ data: { available: false } });
    expect(sh(w.projectPath, 'git', 'status', '--porcelain')).toBe('');
  });

  it('knows the names that hold secrets', () => {
    for (const name of ['.env', '.env.local', 'config/.env.production', 'server.key', 'certs/site.pem', 'id_ed25519', 'keystore.properties', 'app/secrets.json', '.npmrc', 'deploy/.ssh/config', '.aws/credentials', '.docker/config.json', '.envrc', '.config/gh/hosts.yml'])
      expect(isHidden(name), name).toBe(true);
    for (const name of ['src/env.ts', 'README.md', 'keyboard.ts', 'docs/environment.md'])
      expect(isHidden(name), name).toBe(false);
  });
});
