import { execFile, spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { onCleanup, tempDir, waitFor } from './helpers.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const run = promisify(execFile);

describe('the built node', () => {
  it('starts from the command line and answers its own commands', async () => {
    const dataDir = tempDir();
    const node = spawn(process.execPath, [cli, 'serve', '--data-dir', dataDir, '--port', '0']);
    onCleanup(async () => {
      node.kill();
      await new Promise((resolve) => node.once('exit', resolve));
    });
    let output = '';
    node.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    node.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    await waitFor(() => /Listening on ws:\/\/127\.0\.0\.1:\d+/.test(output), `the node to start, got: ${output}`, 15_000);
    const port = /127\.0\.0\.1:(\d+)/.exec(output)?.[1] ?? '';
    const args = ['--data-dir', dataDir, '--port', port];

    const status = await run(process.execPath, [cli, 'status', ...args]);
    expect(status.stdout).toMatch(/api\s+ok/);
    expect(status.stdout).toMatch(/outbox\s+ok/);

    const pair = await run(process.execPath, [cli, 'pair', ...args]);
    expect(pair.stdout).toMatch(/Pairing code: [A-Z2-9]{4}-[A-Z2-9]{4}/);
    expect(pair.stdout).toMatch(/Permission:\s+view/);

    await run(process.execPath, [cli, 'project', 'add', dataDir, '--name', 'Smoke', ...args]);
    const projects = await run(process.execPath, [cli, 'projects', ...args]);
    expect(projects.stdout).toMatch(/Smoke/);

    const created = await run(process.execPath, [cli, 'task', 'new', 'Smoke', 'Fix', 'the', 'header', '--json', ...args]);
    expect(JSON.parse(created.stdout)).toMatchObject({ key: 'T-1' });
    const tasks = await run(process.execPath, [cli, 'tasks', 'Smoke', ...args]);
    expect(tasks.stdout).toMatch(/T-1\s+backlog\s+Fix the header/);
    const agents = await run(process.execPath, [cli, 'agents', 'Smoke', '--json', ...args]);
    expect(JSON.parse(agents.stdout)).toEqual([]);
    await expect(run(process.execPath, [cli, 'send', 'Smoke', 'Nobody', 'hello', ...args])).rejects.toMatchObject({
      stderr: expect.stringMatching(/no agent "Nobody"/) as unknown,
    });

    const file = join(tempDir(), 'smoke.warsha');
    const backup = await run(process.execPath, [cli, 'backup', 'Smoke', file, '--json', ...args]);
    expect(JSON.parse(backup.stdout)).toMatchObject({ file, name: 'Smoke', format: 'warsha-project-backup' });
    await expect(run(process.execPath, [cli, 'restore', file, '--path', dataDir, ...args])).rejects.toMatchObject({
      stderr: expect.stringMatching(/already running/) as unknown,
    });
    // Each step starts a new process, which is slow while the other test files run beside it.
  }, 60_000);

  it('says so plainly when no node is running', async () => {
    const dataDir = tempDir();
    await expect(run(process.execPath, [cli, 'status', '--data-dir', dataDir])).rejects.toMatchObject({
      stderr: expect.stringMatching(/Run "warsha serve" first/) as unknown,
    });
  });
});
