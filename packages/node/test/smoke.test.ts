import { execFile, spawn } from 'node:child_process';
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
  });

  it('says so plainly when no node is running', async () => {
    const dataDir = tempDir();
    await expect(run(process.execPath, [cli, 'status', '--data-dir', dataDir])).rejects.toMatchObject({
      stderr: expect.stringMatching(/Run "warsha serve" first/) as unknown,
    });
  });
});
