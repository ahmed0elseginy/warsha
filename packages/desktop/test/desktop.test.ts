import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import type { ProjectState, ProjectSummary } from '@warsha/contracts';
import { describe, expect, it } from 'vitest';
import { onCleanup, tempDir } from '../../node/test/helpers.js';
import { configuredPort, findRunningNode, freePort, NodeProcess, provesItself, type NodeLaunch } from '../src/nodeProcess.js';
import { autostartEntry, LogFiles, loadSettings, saveSettings, setLinuxAutostart, settingsFile } from '../src/settings.js';
import { languageOf, stringsFor } from '../src/strings.js';
import { summarize } from '../src/summary.js';
import { Updater } from '../src/updates.js';

const CLI = join(import.meta.dirname, '..', '..', 'node', 'dist', 'cli.js');
const launch = (dataDir: string): NodeLaunch => ({ command: process.execPath, args: [CLI, 'serve', '--report', '--data-dir', dataDir], env: { ...process.env } });

const project = (id: string, name: string): ProjectSummary => ({ id, name, path: `/code/${name}`, status: 'ready', createdAt: '2026-12-13T08:00:00.000Z' });
const agent = (id: string, name: string, status: string, extra: Record<string, unknown> = {}) => ({ id, name, status, removed: false, hold: null, currentTaskId: null, ...extra });

describe('the tray summary', () => {
  it('counts working agents, open questions and commands waiting, per project', () => {
    const t = stringsFor('en');
    const shop = {
      stages: [{ key: 'build', name: 'Build' }],
      tasks: [{ id: 'k1', key: 'API-14', stage: 'build' }],
      agents: [agent('a1', 'Naml', 'working', { currentTaskId: 'k1' }), agent('a2', 'Uqab', 'working'), agent('a3', 'Fil', 'idle')],
      questions: [{ id: 'q1', agentId: 'a3', answer: null }, { id: 'q2', agentId: 'a3', answer: 'yes' }],
      permissions: [{ id: 'p1', agentId: 'a1', decision: null }],
    } as unknown as ProjectState;
    const docs = { stages: [], tasks: [], agents: [agent('b1', 'Saluqi', 'idle')], questions: [], permissions: [] } as unknown as ProjectState;
    const profile = { stages: [], tasks: [], agents: [agent('c1', 'Ankabut', 'waiting', { hold: { reason: 'agent-tokens', detail: 'at its limit', at: '' } })], questions: [], permissions: [] } as unknown as ProjectState;
    const s = summarize([project('p1', 'storefront-api'), project('p2', 'docs-site'), project('p3', 'profile'), { ...project('p4', 'old'), status: 'archived' }], { p1: shop, p2: docs, p3: profile }, t);

    expect(s.projects).toBe(3);
    expect(s.working).toEqual([
      { name: 'Naml', detail: 'storefront-api · API-14 · Build' },
      { name: 'Uqab', detail: 'storefront-api' },
    ]);
    expect(s.waiting).toBe(2);
    expect(s.waitingDetail).toBe('Fil asks · Naml wants to run a command');
    expect(s.waitingProject).toBe('p1');
    expect(s.lines.map((l) => [l.name, l.dot, l.detail])).toEqual([
      ['storefront-api', 'working', 'Naml and Uqab working'],
      ['docs-site', 'done', 'Idle'],
      ['profile', 'waiting', 'Ankabut is stopped: at its limit'],
    ]);
  });

  it('speaks Arabic when the computer does', () => {
    expect(languageOf(['ar-EG', 'en-US'])).toBe('ar');
    expect(languageOf(['en-GB'])).toBe('en');
    expect(languageOf([])).toBe('en');
    expect(stringsFor('ar').working(['نمل', 'عُقاب', 'فيل'])).toBe('نمل، عُقاب وفيل يعملون');
  });
});

describe('updates', () => {
  const updater = (packaged: boolean, platform: NodeJS.Platform, appImage?: string) =>
    new Updater({ packaged, version: '0.1.0', platform, appImage, installedAt: null, log: () => undefined, onChange: () => undefined });

  it('install themselves only where the copy can be replaced: Windows and the AppImage', () => {
    expect(updater(true, 'win32').canInstall).toBe(true);
    expect(updater(true, 'linux', '/home/a/Warsha.AppImage').canInstall).toBe(true);
    // The .deb, and an unsigned Mac app, are told about a new version and offered the download.
    expect(updater(true, 'linux').canInstall).toBe(false);
    expect(updater(true, 'darwin').canInstall).toBe(false);
  });

  it('say a copy run from source gets none, without asking GitHub', async () => {
    const source = updater(false, 'linux');
    expect(source.get().status).toEqual({ state: 'unavailable' });
    expect((await source.check()).status).toEqual({ state: 'unavailable' });
    expect(updater(true, 'win32').get().status).toEqual({ state: 'idle' });
  });
});

describe('desktop settings', () => {
  it('starts with login off, keeps what is saved and sets aside a damaged file', () => {
    const dir = tempDir();
    expect(loadSettings(dir)).toEqual({ version: 1, openAtLogin: false, installed: null });
    saveSettings(dir, { version: 1, openAtLogin: true, installed: { version: '0.1.0', since: '2026-12-13T10:00:00.000Z' } });
    expect(loadSettings(dir)).toEqual({ version: 1, openAtLogin: true, installed: { version: '0.1.0', since: '2026-12-13T10:00:00.000Z' } });
    writeFileSync(settingsFile(dir), '{ not json');
    expect(loadSettings(dir).openAtLogin).toBe(false);
    expect(existsSync(settingsFile(dir))).toBe(false);
  });

  it('writes and removes the Linux autostart entry, starting in the tray', () => {
    const config = tempDir();
    const env = { XDG_CONFIG_HOME: config };
    setLinuxAutostart(true, '/opt/Warsha/warsha', env);
    const file = join(config, 'autostart', 'warsha.desktop');
    expect(readFileSync(file, 'utf8')).toContain('Exec=/opt/Warsha/warsha --hidden');
    setLinuxAutostart(false, '/opt/Warsha/warsha', env);
    expect(existsSync(file)).toBe(false);
    expect(autostartEntry('/home/x/My Apps/Warsha.AppImage')).toContain('Exec="/home/x/My Apps/Warsha.AppImage" --hidden');
  });

  it('keeps 14 days of log files', () => {
    const dir = tempDir();
    const logs = new LogFiles(dir, () => new Date('2026-12-13T10:00:00Z'));
    logs.write('hello   ');
    expect(readFileSync(join(dir, 'warsha-2026-12-13.log'), 'utf8')).toBe('2026-12-13T10:00:00.000Z hello\n');
    const old = join(dir, 'warsha-2026-11-20.log');
    writeFileSync(old, 'old\n');
    const past = new Date('2026-11-20T10:00:00Z');
    utimesSync(old, past, past);
    writeFileSync(join(dir, 'notes.txt'), 'not a log');
    utimesSync(join(dir, 'notes.txt'), past, past);
    expect(logs.prune()).toBe(1);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(join(dir, 'notes.txt'))).toBe(true);
  });
});

describe('the node, run by the desktop app', () => {
  it('starts, is found by a second launch, and stops when asked', async () => {
    const dataDir = tempDir();
    const port = (await freePort(20_000 + Math.floor(Math.random() * 20_000)))!;
    const lines: string[] = [];
    const node = new NodeProcess(launch(dataDir), (line) => lines.push(line));
    onCleanup(() => node.stop());

    const outcome = await node.start(port);
    expect(outcome).toEqual({ kind: 'ready', port });
    expect(node.running).toBe(true);
    expect(configuredPort(dataDir, 1)).toBe(4517);

    // A second copy of the app finds it and uses it instead of starting another.
    expect(await findRunningNode(dataDir, port)).toMatchObject({ port });
    expect(await findRunningNode(tempDir(), port)).toBeNull();

    let unasked = false;
    node.onExit(() => (unasked = true));
    await node.stop();
    expect(node.running).toBe(false);
    expect(unasked).toBe(false);
    // It closed cleanly: the lock is gone and the port is free again.
    expect(existsSync(join(dataDir, 'node.lock'))).toBe(false);
    expect(await freePort(port, 1)).toBe(port);
    expect(lines.some((l) => l.startsWith('node: {"ready"'))).toBe(true);
  }, 30_000);

  it('never uses a program on the port that cannot prove it is this folder\'s node', async () => {
    const dataDir = tempDir();
    const port = (await freePort(20_000 + Math.floor(Math.random() * 20_000)))!;
    const node = new NodeProcess(launch(dataDir), () => undefined);
    onCleanup(() => node.stop());
    expect((await node.start(port)).kind).toBe('ready');
    expect(await provesItself(dataDir, port)).toBe(true);
    // A challenge that is not 64 hex characters is refused.
    expect((await fetch(`http://127.0.0.1:${port}/local-proof?nonce=abc`)).status).toBe(400);
    await node.stop();

    // Another program takes the port and answers everything, and the folder still holds a
    // secret from the node's last start: it is not trusted.
    const impostor = createHttpServer((_request, response) => response.end('0'.repeat(64)));
    await new Promise<void>((resolve) => impostor.listen(port, '127.0.0.1', resolve));
    onCleanup(() => new Promise<void>((resolve) => impostor.close(() => resolve())));
    expect(existsSync(join(dataDir, 'local-proof.key'))).toBe(true);
    expect(await provesItself(dataDir, port)).toBe(false);
    expect(await findRunningNode(dataDir, port)).toBeNull();
    // Without the folder's secret nothing is trusted at all.
    expect(await provesItself(tempDir(), port)).toBe(false);
  }, 30_000);

  it('never trusts a program that passes the question on to the real node on another port', async () => {
    const dataDir = tempDir();
    const realPort = (await freePort(20_000 + Math.floor(Math.random() * 20_000)))!;
    const node = new NodeProcess(launch(dataDir), () => undefined);
    onCleanup(() => node.stop());
    expect((await node.start(realPort)).kind).toBe('ready');
    // The impostor holds the port the app checks and asks the real node for each answer.
    const relay = createHttpServer((request, response) => {
      fetch(`http://127.0.0.1:${realPort}${request.url ?? '/'}`)
        .then(async (answer) => response.writeHead(answer.status).end(await answer.text()))
        .catch(() => response.writeHead(502).end());
    });
    await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
    onCleanup(() => new Promise<void>((resolve) => relay.close(() => resolve())));
    const relayPort = (relay.address() as { port: number }).port;
    expect(await provesItself(dataDir, realPort)).toBe(true);
    expect(await provesItself(dataDir, relayPort)).toBe(false);
    expect(await findRunningNode(dataDir, relayPort)).toBeNull();
  }, 30_000);

  it('says the port is in use, with the code the window shows', async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    onCleanup(() => new Promise<void>((resolve) => blocker.close(() => resolve())));
    const port = (blocker.address() as { port: number }).port;

    const node = new NodeProcess(launch(tempDir()), () => undefined);
    onCleanup(() => node.stop());
    const outcome = await node.start(port);
    expect(outcome).toMatchObject({ kind: 'failed', code: 'EADDRINUSE', port });
    expect(node.running).toBe(false);
    expect(await freePort(port)).not.toBe(port);
  }, 30_000);

  it('tells the app when the node ends without being asked', async () => {
    const dataDir = tempDir();
    const port = (await freePort(20_000 + Math.floor(Math.random() * 20_000)))!;
    const node = new NodeProcess(launch(dataDir), () => undefined);
    onCleanup(() => node.stop());
    expect((await node.start(port)).kind).toBe('ready');
    const ended = new Promise<number | null>((resolve) => node.onExit(resolve));
    // What a crash looks like from outside.
    const pid = Number(readFileSync(join(dataDir, 'node.lock'), 'utf8').match(/\d+/)?.[0]);
    process.kill(pid, 'SIGKILL');
    // Killed by a signal there is no exit code; Windows has no signals and reports code 1.
    expect(await ended).toBe(process.platform === 'win32' ? 1 : null);
    expect(node.running).toBe(false);
  }, 30_000);
});
