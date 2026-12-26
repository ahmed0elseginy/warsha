import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, session, shell, Tray, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron';
import { createWarshaStore, NodeClient, nodeUrl, type WarshaStore } from '@warsha/client-runtime';
import { defaultDataDir, DEFAULT_PORT, readLocalIdentity, setConfigPort } from '@warsha/node/local';
import { configuredPort, findRunningNode, freePort, NodeProcess, type NodeLaunch } from './nodeProcess.js';
import { LogFiles, loadSettings, saveSettings, setLinuxAutostart, type DesktopSettings } from './settings.js';
import { languageOf, stringsFor, type Strings } from './strings.js';
import { summarize, type TraySummary } from './summary.js';
import { RELEASES, Updater } from './updates.js';

const here = dirname(fileURLToPath(import.meta.url));
const staticDir = join(here, 'static');
const preload = join(here, 'preload.cjs');
const shellPage = join(staticDir, 'shell.html');
const dataDir = process.env.WARSHA_HOME ?? defaultDataDir();
const startHidden = process.argv.includes('--hidden');
/** `--smoke=<folder>`: start, picture each screen of the desktop app into the folder, report and quit. Used by the release checks. */
const smokeDir = process.argv.find((a) => a.startsWith('--smoke='))?.slice('--smoke='.length) ?? null;

/** What the app is doing with the node, and so what the window and the tray show. */
type NodeState =
  | { kind: 'starting' }
  | { kind: 'ready'; port: number; own: boolean }
  | { kind: 'failed'; title: 'failed' | 'stopped'; message: string; detail: string; port: number; portInUse: boolean };

let state: NodeState = { kind: 'starting' };
let settings: DesktopSettings;
let logs: LogFiles;
let t: Strings;
let node: NodeProcess;
let tray: Tray | null = null;
let window: BrowserWindow | null = null;
let quitWindow: BrowserWindow | null = null;
let client: NodeClient | null = null;
let warsha: WarshaStore | null = null;
let summary: TraySummary | null = null;
let quitting = false;
let updater: Updater;
/** Set by "Restart now": once the node has stopped, the downloaded update is installed and Warsha starts again. */
let restartIntoUpdate = false;

/** How to run the node: the bundled copy in an installed app, the workspace's while developing. */
function launch(): NodeLaunch {
  if (app.isPackaged) {
    return {
      command: process.execPath,
      args: [join(app.getAppPath(), 'node', 'dist', 'cli.js'), 'serve', '--report', '--data-dir', dataDir],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    };
  }
  return {
    command: process.env.WARSHA_NODE_BIN ?? 'node',
    args: [join(here, '..', '..', 'node', 'dist', 'cli.js'), 'serve', '--report', '--data-dir', dataDir],
    env: { ...process.env },
  };
}

const origin = (): string | null => (state.kind === 'ready' ? `http://127.0.0.1:${state.port}` : null);

// ---------- the node ----------

async function startNode(): Promise<void> {
  state = { kind: 'starting' };
  refreshTray();
  const port = configuredPort(dataDir, DEFAULT_PORT);
  const running = await findRunningNode(dataDir, port);
  if (running) {
    logs.write(`using the node already running on port ${port}`);
    state = { kind: 'ready', port, own: false };
  } else {
    const outcome = await node.start(port);
    if (outcome.kind === 'ready') {
      state = { kind: 'ready', port: outcome.port, own: true };
    } else {
      const portInUse = outcome.code === 'EADDRINUSE';
      state = { kind: 'failed', title: 'failed', message: portInUse ? t.portInUse(outcome.port) : t.notStarted, detail: outcome.message, port: outcome.port, portInUse };
    }
  }
  connectClient();
  refreshTray();
  if (window) void showContent(window);
}

function connectClient(): void {
  warsha?.dispose();
  client?.close();
  warsha = null;
  client = null;
  summary = null;
  if (state.kind !== 'ready') return;
  const identity = readIdentity();
  if (!identity) return;
  client = new NodeClient({ url: nodeUrl('127.0.0.1', state.port), identity });
  client.connect();
  const store = createWarshaStore(client);
  warsha = store;
  const watching = new Map<string, () => void>();
  let pending: NodeJS.Timeout | null = null;
  store.store.subscribe((s) => {
    for (const project of s.node?.projects ?? []) {
      if (project.status !== 'archived' && !watching.has(project.id)) watching.set(project.id, store.watchProject(project.id));
    }
    // Many events can arrive at once; the tray is rebuilt at most a few times a second.
    pending ??= setTimeout(() => {
      pending = null;
      const latest = store.store.getState();
      summary = latest.node ? summarize(latest.node.projects, latest.projects, t) : null;
      refreshTray();
    }, 250);
  });
}

function readIdentity(): ReturnType<typeof readLocalIdentity> {
  // A damaged key file shows as "not connected" in the tray instead of stopping the app.
  try {
    return readLocalIdentity(dataDir);
  } catch (error) {
    logs.write(`could not read this computer's key: ${String(error)}`);
    return null;
  }
}

// ---------- the window ----------

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 360,
    minHeight: 480,
    show: false,
    title: 'Warsha',
    icon: join(staticDir, 'mark-256.png'),
    backgroundColor: '#17171B',
    autoHideMenuBar: true,
    webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.on('close', (event) => {
    // Closing the window leaves Warsha working in the tray; only Quit stops it.
    if (quitting) return;
    event.preventDefault();
    win.hide();
  });
  win.on('closed', () => {
    if (window === win) window = null;
  });
  // Links out of Warsha open in the browser; the window only ever shows Warsha itself.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (isOwnPage(url)) return;
    event.preventDefault();
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
  });
  return win;
}

/**
 * Warsha's own web app: the node's address, but never a preview. A preview is someone's dev
 * server shown through the node, so it gets neither the window nor the desktop bridge.
 */
function isWebApp(url: string): boolean {
  const home = origin();
  if (!home) return false;
  try {
    const parsed = new URL(url);
    return parsed.origin === home && !parsed.pathname.startsWith('/preview/');
  } catch {
    return false;
  }
}

function isShellPage(url: string): boolean {
  return url.startsWith('file://') && fileURLToPath(url.split(/[?#]/)[0] ?? '') === shellPage;
}

function isOwnPage(url: string): boolean {
  return isWebApp(url) || isShellPage(url);
}

async function showContent(win: BrowserWindow): Promise<void> {
  if (state.kind === 'starting') return;
  if (state.kind === 'failed') {
    await win.loadFile(shellPage, { query: { view: 'failure' } });
    return;
  }
  const home = origin()!;
  if (!win.webContents.getURL().startsWith(home)) await win.loadURL(`${home}/`);
  // The window pairs itself once, as any browser does; its key stays in the window's storage.
  const paired = (await win.webContents.executeJavaScript("localStorage.getItem('warsha.identity') !== null", true)) as boolean;
  if (!paired && client) {
    try {
      await client.whenReady();
      const result = (await client.command({ type: 'pairing.createCode', payload: { scope: 'operate' } })) as { code: string };
      // The page reads a pairing link only as it loads, so the link is loaded afresh, not just set.
      await win.loadURL(`${home}/#pair=${result.code}`);
      await new Promise<void>((resolve) => {
        win.webContents.once('did-finish-load', () => resolve());
        win.webContents.reload();
      });
    } catch (error) {
      logs.write(`could not pair the window: ${String(error)}`);
    }
  }
}

async function showWindow(hash?: string): Promise<void> {
  if (!window) {
    window = createWindow();
    window.once('ready-to-show', () => window?.show());
    await showContent(window);
  } else {
    window.show();
    window.focus();
  }
  if (hash && state.kind === 'ready') await window.loadURL(`${origin()}/#${hash}`);
}

// ---------- the tray ----------

function refreshTray(): void {
  if (!tray) return;
  const items: MenuItemConstructorOptions[] = [];
  if (state.kind === 'ready') {
    const working = summary?.working.length ?? 0;
    items.push({ label: state.own ? t.running : t.attached, sublabel: summary ? `${t.projects(summary.projects)} · ${t.agentsWorking(working)}` : undefined, enabled: false });
    items.push({ type: 'separator' });
    if (summary && summary.waiting > 0) items.push({ label: t.waitingForYou(summary.waiting), sublabel: summary.waitingDetail, click: () => void showWindow(`/p/${summary?.waitingProject}/questions`) });
    for (const line of summary?.lines ?? []) {
      items.push({ label: line.name, sublabel: line.detail || undefined, click: () => void showWindow(`/p/${line.id}`) });
    }
    if (summary && (summary.waiting > 0 || summary.lines.length > 0)) items.push({ type: 'separator' });
  } else {
    items.push({ label: state.kind === 'starting' ? t.starting : t.stopped, enabled: false }, { type: 'separator' });
  }
  items.push({ label: t.open, click: () => void showWindow() });
  const first = summary?.lines[0]?.id;
  if (state.kind === 'ready' && first) items.push({ label: t.pairPhone, click: () => void showWindow(`/p/${first}/devices`) });
  items.push({ type: 'separator' });
  items.push({ label: t.quit, sublabel: state.kind === 'ready' && !state.own ? t.quitAttachedDetail : t.quitDetail, click: () => requestQuit() });
  tray.setContextMenu(Menu.buildFromTemplate(items));
  const waiting = summary?.waiting ?? 0;
  tray.setToolTip(state.kind === 'ready' ? `Warsha · ${t.agentsWorking(summary?.working.length ?? 0)}${waiting ? ` · ${t.waitingForYou(waiting)}` : ''}` : 'Warsha');
}

// ---------- quitting ----------

function requestQuit(): void {
  const own = state.kind === 'ready' && state.own;
  if (!own || (summary?.working.length ?? 0) === 0) {
    void quitNow();
    return;
  }
  openQuitWindow();
}

function openQuitWindow(): BrowserWindow {
  if (quitWindow) {
    quitWindow.focus();
    return quitWindow;
  }
  quitWindow = new BrowserWindow({
    width: 460,
    height: 176 + Math.min(summary?.working.length ?? 0, 6) * 45,
    useContentSize: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    title: t.quitTitle,
    icon: join(staticDir, 'mark-256.png'),
    backgroundColor: '#17171B',
    autoHideMenuBar: true,
    webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  quitWindow.on('closed', () => {
    quitWindow = null;
    // Closed without an answer: a later Quit must not start Warsha again.
    if (!quitting) restartIntoUpdate = false;
  });
  void quitWindow.loadFile(shellPage, { query: { view: 'quit' } });
  return quitWindow;
}

async function quitNow(): Promise<void> {
  if (quitting) return;
  quitting = true;
  logs.write('quitting');
  warsha?.dispose();
  client?.close();
  quitWindow?.destroy();
  await node.stop();
  tray?.destroy();
  updater.stop();
  // A downloaded update is installed whenever Warsha quits; "Restart now" also starts it again.
  if (updater.get().status.state === 'ready') {
    logs.write(restartIntoUpdate ? 'installing the update and starting again' : 'installing the update');
    updater.install(restartIntoUpdate);
    // The updater quits Warsha once its installer has started. If it could not start one, quit
    // all the same: the node is stopped and the tray is gone.
    setTimeout(() => app.exit(0), 60_000);
    return;
  }
  app.exit(0);
}

// ---------- calls from the pages ----------

/** Every call from a page is checked against which page it came from. */
function handle(channel: string, from: 'any' | 'shell', fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void {
  ipcMain.handle(`desktop:${channel}`, (event, ...args: unknown[]) => {
    const frame = event.senderFrame;
    // Only the top page of a window, never a frame inside it, and only Warsha's own pages.
    const top = frame !== null && frame === event.sender.mainFrame;
    const url = frame?.url ?? '';
    const isShell = top && isShellPage(url);
    const isApp = top && isWebApp(url) && frame.origin === origin();
    const allowed = from === 'shell' ? isShell : isShell || isApp;
    if (!allowed) throw new Error('Not allowed from this page.');
    return fn(event, ...args);
  });
}

function computer(): unknown {
  return {
    openAtLogin: settings.openAtLogin,
    dataDir,
    port: state.kind === 'starting' ? configuredPort(dataDir, DEFAULT_PORT) : state.port,
    logDir: logs.dir,
    ownNode: state.kind === 'ready' ? state.own : true,
    platform: process.platform,
  };
}

function applyOpenAtLogin(on: boolean): void {
  if (process.platform === 'linux') setLinuxAutostart(on, process.env.APPIMAGE ?? process.execPath);
  else app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
}

async function restartOnPort(port: number): Promise<void> {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Choose a port from 1024 to 65535.');
  if (state.kind === 'ready' && !state.own) throw new Error('The port is set by the Warsha already running on this computer.');
  logs.write(`moving the node to port ${port}`);
  warsha?.dispose();
  client?.close();
  await node.stop();
  setConfigPort(dataDir, port);
  await startNode();
}

/**
 * Drops what the window keeps besides its pairing: the HTTP cache, the service worker and its
 * caches. A screen from an older version can then never be shown again.
 */
async function clearWebCache(): Promise<void> {
  await session.defaultSession.clearCache();
  await session.defaultSession.clearStorageData({ storages: ['serviceworkers', 'cachestorage', 'shadercache'] });
}

/**
 * Removes everything Warsha keeps on this computer and starts it fresh: projects' history, agents,
 * paired devices, keys and task folders. The project folders themselves are not touched.
 */
async function resetData(event: IpcMainInvokeEvent): Promise<boolean> {
  if (state.kind === 'ready' && !state.own) throw new Error(t.resetAttached);
  const parent = BrowserWindow.fromWebContents(event.sender);
  const options: Electron.MessageBoxOptions = {
    type: 'warning',
    title: t.resetTitle,
    message: t.resetTitle,
    detail: t.resetDetail(dataDir),
    buttons: [t.resetConfirm, t.resetCancel],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
  const answer = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  if (answer.response !== 0) return false;
  logs.write(`resetting: removing ${dataDir}`);
  warsha?.dispose();
  client?.close();
  warsha = null;
  client = null;
  await node.stop();
  try {
    // Windows can hold a file for a moment after the node exits.
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    // The window's pairing belonged to the old data, so its storage goes too.
    await session.defaultSession.clearStorageData();
    await clearWebCache();
    if (window) await window.loadURL('about:blank');
  } finally {
    // Whatever could not be removed, Warsha is never left without its node.
    await startNode();
  }
  return true;
}

function registerCalls(): void {
  handle('clearCache', 'any', async () => {
    await clearWebCache();
    logs.write('cleared the window cache');
    window?.webContents.reloadIgnoringCache();
  });
  handle('resetData', 'any', (event) => resetData(event));
  handle('computer', 'any', () => computer());
  handle('setOpenAtLogin', 'any', (_event, on) => {
    settings = { ...settings, openAtLogin: on === true };
    saveSettings(app.getPath('userData'), settings);
    applyOpenAtLogin(settings.openAtLogin);
    return computer();
  });
  handle('setPort', 'any', (_event, port) => restartOnPort(Number(port)));
  handle('showLogs', 'any', () => shell.openPath(logs.dir));
  // The system's own folder dialog. The node runs on this computer, so the path it gives is one the node can open.
  handle('chooseFolder', 'any', async (event) => {
    const parent = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.OpenDialogOptions = { title: t.chooseFolder, buttonLabel: t.chooseFolderButton, properties: ['openDirectory', 'createDirectory'] };
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  handle('page', 'shell', () => ({
    language: languageOf(app.getPreferredSystemLanguages()),
    // Plain text only: functions cannot be sent to a page.
    words: {
      quitTitle: t.quitTitle,
      quitBody: t.quitBody(summary?.working.length ?? 0),
      keepWorking: t.keepWorking,
      quitAndStop: t.quitAndStop,
      portHint: t.portHint,
      logsHint: t.logsHint,
      showLogs: t.showLogs,
      anotherPort: t.anotherPort,
      tryAgain: t.tryAgain,
    },
    failure: state.kind === 'failed' ? { title: state.title === 'stopped' ? t.stoppedTitle : t.failedTitle, message: state.message, detail: state.detail, portInUse: state.portInUse } : null,
    working: summary?.working ?? [],
  }));
  handle('retry', 'shell', () => startNode());
  handle('anotherPort', 'shell', async () => {
    const current = state.kind === 'failed' ? state.port : configuredPort(dataDir, DEFAULT_PORT);
    const port = await freePort(current + 1);
    if (port === null) throw new Error('No free port was found.');
    await restartOnPort(port);
  });
  handle('confirmQuit', 'shell', () => quitNow());
  handle('cancelQuit', 'shell', () => {
    restartIntoUpdate = false;
    quitWindow?.close();
  });
  handle('updates', 'any', () => updater.get());
  handle('checkUpdates', 'any', () => updater.check());
  handle('installUpdate', 'any', () => {
    if (updater.get().status.state !== 'ready') return;
    // Working agents are asked to stop first, through the same question as Quit.
    restartIntoUpdate = true;
    requestQuit();
  });
  handle('openReleases', 'any', (_event, version) => {
    // Only the releases page or one release of it, never an address a page chose.
    const tag = typeof version === 'string' && /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version) ? `/tag/v${version}` : '';
    return shell.openExternal(`${RELEASES}${tag}`);
  });
}

// ---------- the smoke check ----------

async function smoke(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const report: Record<string, unknown> = { version: app.getVersion(), platform: process.platform, state: state.kind };
  const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  // A screenshot under a virtual display can fail once (UnknownVizError) while the app is fine,
  // as it did for 0.1.2 on Linux; it is tried again before the check fails.
  const picture = async (win: BrowserWindow, name: string) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        writeFileSync(join(dir, `${name}.png`), (await win.webContents.capturePage()).toPNG());
        return;
      } catch (error) {
        if (attempt >= 3) throw error;
        await settle(1000);
      }
    }
  };
  const rendered = async (win: BrowserWindow, selector: string) => {
    for (let i = 0; i < 100; i += 1) {
      if ((await win.webContents.executeJavaScript(`document.querySelector(${JSON.stringify(selector)}) !== null`, true)) as boolean) return true;
      await settle(100);
    }
    return false;
  };
  try {
    await showWindow();
    const win = window!;
    if (state.kind === 'ready') {
      report.port = state.port;
      report.ownNode = state.own;
      report.app = await rendered(win, '#root > *');
      report.folderPicker = (await win.webContents.executeJavaScript("typeof window.warshaDesktop?.chooseFolder === 'function'", true)) as boolean;
      await settle(1500);
      await picture(win, 'window');
      const first = summary?.lines[0]?.id;
      if (first) await win.loadURL(`${origin()}/#/p/${first}/settings/computer`);
      report.thisComputer = await rendered(win, '[role="switch"]');
      await settle(800);
      await picture(win, 'this-computer');
      if (first) await win.loadURL(`${origin()}/#/p/${first}/settings/about`);
      report.about = await rendered(win, '.pn');
      await settle(800);
      await picture(win, 'about');
      report.summary = summary;
      report.updates = updater.get();
      {
        const quit = openQuitWindow();
        await new Promise<void>((resolve) => quit.webContents.once('did-finish-load', () => resolve()));
        report.quit = await rendered(quit, '#q-quit');
        await settle(800);
        await picture(quit, 'quit');
      }
    } else {
      report.failure = state.kind === 'failed' ? state.detail : null;
      await settle(1500);
      await picture(win, 'failure');
      if (state.kind === 'failed' && state.portInUse) {
        // Press "Use another port" as the owner would, and check Warsha comes up there.
        await win.webContents.executeJavaScript("document.getElementById('f-port').click()", true);
        for (let i = 0; i < 300 && (state.kind as string) !== 'ready'; i += 1) await settle(100);
        report.recoveredPort = (state as NodeState).kind === 'ready' ? (state as { port: number }).port : null;
        report.recovered = await rendered(win, '#root > *');
        await settle(1500);
        await picture(win, 'recovered');
      }
    }
  } catch (error) {
    report.error = String(error);
  }
  writeFileSync(join(dir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  await quitNow();
}

// ---------- start ----------

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on('second-instance', () => void showWindow());
  app.on('window-all-closed', () => {
    // Warsha keeps running in the tray with no window open.
  });
  app.on('before-quit', (event) => {
    // Cmd Q and the system's own quit go through the same question as the tray's Quit.
    if (quitting) return;
    event.preventDefault();
    requestQuit();
  });
  app.on('activate', () => void showWindow());
  void app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    t = stringsFor(languageOf(app.getPreferredSystemLanguages()));
    logs = new LogFiles(join(app.getPath('userData'), 'logs'));
    logs.prune();
    logs.write(`Warsha desktop ${app.getVersion()} starting; data folder ${dataDir}`);
    settings = loadSettings(app.getPath('userData'));
    if (settings.installed?.version !== app.getVersion()) {
      // A new version: screens cached by the one before must not be shown.
      await clearWebCache().catch((error: unknown) => logs.write(`could not clear the cache: ${String(error)}`));
      settings = { ...settings, installed: { version: app.getVersion(), since: new Date().toISOString() } };
      saveSettings(app.getPath('userData'), settings);
    }
    node = new NodeProcess(launch(), (line) => logs.write(line));
    node.onExit((code) => {
      if (quitting) return;
      logs.write(`the node stopped by itself (${code})`);
      const port = state.kind === 'ready' ? state.port : configuredPort(dataDir, DEFAULT_PORT);
      state = { kind: 'failed', title: 'stopped', message: t.exited, detail: `exit code ${code}`, port, portInUse: false };
      connectClient();
      refreshTray();
      // A window already open still shows the web app of the node that ended.
      if (window) void showContent(window);
      void showWindow();
    });
    registerCalls();
    // Only Warsha's own pages may show notices or write to the clipboard. A preview is someone's
    // dev server, and Electron grants whatever a page asks for unless told otherwise.
    const granted = new Set(['notifications', 'clipboard-sanitized-write']);
    const ownPage = (url: string | undefined): boolean => url !== undefined && (isWebApp(url) || isShellPage(url));
    session.defaultSession.setPermissionRequestHandler((_contents, permission, done, details) => {
      done(granted.has(permission) && details.isMainFrame && ownPage(details.requestingUrl));
    });
    session.defaultSession.setPermissionCheckHandler((_contents, _permission, requestingOrigin, details) => {
      return ownPage(details.requestingUrl ?? requestingOrigin);
    });
    updater = new Updater({
      packaged: app.isPackaged,
      version: app.getVersion(),
      platform: process.platform,
      appImage: process.env.APPIMAGE,
      installedAt: settings.installed?.since ?? null,
      log: (line) => logs.write(line),
      onChange: (updates) => window?.webContents.send('desktop:updates', updates),
    });
    if (!smokeDir) updater.start();
    tray = new Tray(nativeImage.createFromPath(join(staticDir, process.platform === 'darwin' ? 'favicon-32.png' : 'mark-64.png')).resize({ width: process.platform === 'win32' ? 16 : 22 }));
    tray.on('click', () => void showWindow());
    refreshTray();
    await startNode();
    if (smokeDir) {
      await smoke(smokeDir);
      return;
    }
    if (!startHidden || state.kind === 'failed') await showWindow();
  });
}
