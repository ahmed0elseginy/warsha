import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { z } from 'zod';
import { CdpPipe, START_MS } from './cdp.js';
import { findBrowser, type FoundBrowser } from './findBrowser.js';
import type { Decide } from './guard.js';
import { startBrowserProxy, type BrowserProxy } from './proxy.js';

/** The page size an agent's browser works at. */
export const VIEW = { width: 1280, height: 800 } as const;
/** At most this often a new picture goes to whoever watches. */
const FRAME_MS = 200;
/** A browser nobody used or watched for this long is closed. */
const IDLE_MS = 15 * 60_000;
const MAX_BROWSERS = 4;
const MAX_LINES = 500;
const MAX_TEXT = 24_000;

/** What someone watching an agent's browser sees. */
export interface BrowserView {
  open: boolean;
  /** A JPEG picture of the page, in base64. */
  frame?: string;
  width?: number;
  height?: number;
  url?: string;
  title?: string;
}

export interface BrowserToolResult {
  ok: boolean;
  text: string;
  image?: { data: string; mimeType: string };
}

export const KEYS = ['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', 'Space'] as const;
export type Key = (typeof KEYS)[number];
const KEY_CODES: Record<Key, { code: string; keyCode: number; text?: string; key?: string }> = {
  Enter: { code: 'Enter', keyCode: 13, text: '\r' },
  Tab: { code: 'Tab', keyCode: 9 },
  Escape: { code: 'Escape', keyCode: 27 },
  Backspace: { code: 'Backspace', keyCode: 8 },
  Delete: { code: 'Delete', keyCode: 46 },
  ArrowUp: { code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { code: 'ArrowRight', keyCode: 39 },
  PageUp: { code: 'PageUp', keyCode: 33 },
  PageDown: { code: 'PageDown', keyCode: 34 },
  Home: { code: 'Home', keyCode: 36 },
  End: { code: 'End', keyCode: 35 },
  Space: { code: 'Space', keyCode: 32, text: ' ', key: ' ' },
};

/** What the person watching may do: the same browser, at the same time as the agent. */
export const OwnerInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('click'), x: z.number().min(0).max(1), y: z.number().min(0).max(1) }),
  z.object({ kind: z.literal('wheel'), x: z.number().min(0).max(1), y: z.number().min(0).max(1), dy: z.number().min(-5000).max(5000) }),
  z.object({ kind: z.literal('text'), text: z.string().min(1).max(2000) }),
  z.object({ kind: z.literal('key'), key: z.enum(KEYS) }),
  z.object({ kind: z.literal('back') }),
  z.object({ kind: z.literal('open'), url: z.string().min(1).max(2000) }),
]);
export type OwnerInput = z.infer<typeof OwnerInput>;

/** Only web addresses: never files on this computer, nor the browser's own pages. */
export function webAddress(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.includes('://') ? raw : `http://${raw}`);
  } catch {
    throw new Error(`"${raw}" is not a web address.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http and https addresses open in the agent browser.');
  return url.toString();
}

/** Where a page may be: the web, a blank page, or the browser's own error page. */
const allowedPage = (url: string): boolean => /^(https?:|about:blank|chrome-error:)/.test(url);

const FLAGS = [
  '--headless=new',
  '--remote-debugging-pipe',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--disable-sync',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-default-apps',
  '--password-store=basic',
  '--use-mock-keychain',
  '--mute-audio',
  `--window-size=${VIEW.width},${VIEW.height}`,
];

interface AxNode {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: string };
  name?: { value?: string };
  value?: { value?: unknown };
  properties?: Array<{ name: string; value: { value?: unknown } }>;
  childIds?: string[];
  backendDOMNodeId?: number;
}

/** Things an agent can act on, each given a ref in the page outline. */
const ACTIONABLE = new Set(['button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'listbox', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'switch', 'slider', 'spinbutton', 'treeitem']);
/** Their own text says enough: what is inside them is not listed again. */
const LEAF = new Set(['button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'switch', 'slider', 'spinbutton', 'heading', 'image', 'img']);

/** Deletes a profile; Chrome may still be writing to it as it exits, so it never throws. */
const remove = (dir: string): void => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch {
    // Left for the next start, which clears the whole folder.
  }
};

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
/** A value from the browser as text: it sends strings, numbers and booleans here. */
const plain = (value: unknown): string => (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : '');
const quoted = (text: string) => `"${text.replace(/\s+/g, ' ').trim().slice(0, 200)}"`;

/**
 * One agent's browser: an installed Chrome-like browser run headless, in a fresh profile
 * that is deleted when it closes, driven over a pipe only the node holds. The agent acts
 * through Warsha's tools; the person watches it live and may click and type in it too.
 */
export class AgentBrowser {
  private process: ChildProcess | null = null;
  private cdp: CdpPipe | null = null;
  private session = '';
  private targetId = '';
  private refs = new Map<string, number>();
  private lastFrame: BrowserView | null = null;
  private watched = false;
  private ackTimer: NodeJS.Timeout | null = null;
  private closed = false;
  url = 'about:blank';
  title = '';
  readonly startedAt = new Date().toISOString();
  /** Settles once the browser's process is gone and its profile deleted. */
  readonly exited: Promise<void>;
  private markExited: () => void = () => undefined;
  lastUsed = Date.now();

  constructor(
    private readonly found: FoundBrowser,
    private readonly dir: string,
    private readonly emit: (view: BrowserView) => void,
    private readonly onEnd: () => void,
    private readonly decide: Decide,
  ) {
    this.exited = new Promise((done) => (this.markExited = done));
  }

  async start(): Promise<void> {
    remove(this.dir);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.proxy = await startBrowserProxy(this.decide, (reason) => (this.refused = reason));
    const network = [
      // Every connection goes through the node's proxy, this computer's own addresses too.
      `--proxy-server=http://127.0.0.1:${this.proxy.port}`,
      '--proxy-bypass-list=<-loopback>',
      // WebRTC could otherwise send UDP straight out, around the proxy.
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--disable-quic',
    ];
    const child = spawn(this.found.path, [...FLAGS, ...network, `--user-data-dir=${this.dir}`, 'about:blank'], {
      stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
    });
    this.process = child;
    const failed = new Promise<never>((_, reject) => child.once('error', (error) => reject(error)));
    child.once('exit', () => {
      this.end();
      remove(this.dir);
      this.markExited();
    });
    const cdp = new CdpPipe(child.stdio[3] as Writable, child.stdio[4] as Readable, () => this.end());
    this.cdp = cdp;
    await Promise.race([cdp.send('Browser.getVersion', {}, undefined, START_MS), failed]);
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => undefined);
    const { targetInfos } = (await cdp.send('Target.getTargets')) as { targetInfos: Array<{ targetId: string; type: string }> };
    const page = targetInfos.find((t) => t.type === 'page');
    this.targetId = page ? page.targetId : ((await cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string }).targetId;
    this.session = ((await cdp.send('Target.attachToTarget', { targetId: this.targetId, flatten: true })) as { sessionId: string }).sessionId;

    cdp.on('Target.targetInfoChanged', (params) => this.onTarget(params.targetInfo as TargetInfo));
    cdp.on('Target.targetCreated', (params) => this.onTarget(params.targetInfo as TargetInfo));
    cdp.on('Target.targetDestroyed', (params) => params.targetId === this.targetId && this.end());
    cdp.on('Page.frameNavigated', (params, sessionId) => {
      const frame = params.frame as { parentId?: string; url: string };
      if (sessionId !== this.session || frame.parentId) return;
      this.url = frame.url;
      if (!allowedPage(frame.url)) void this.call('Page.navigate', { url: 'about:blank' }).catch(() => undefined);
    });
    cdp.on('Page.screencastFrame', (params, sessionId) => {
      if (sessionId !== this.session) return;
      const meta = params.metadata as { deviceWidth?: number; deviceHeight?: number };
      this.lastFrame = { open: true, frame: params.data as string, width: meta.deviceWidth ?? VIEW.width, height: meta.deviceHeight ?? VIEW.height, url: this.url, title: this.title };
      this.emit(this.lastFrame);
      // The next picture comes only after this one is acknowledged: that sets the pace.
      if (this.ackTimer) clearTimeout(this.ackTimer);
      this.ackTimer = setTimeout(() => void this.call('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => undefined), FRAME_MS);
    });

    await cdp.send('Target.setDiscoverTargets', { discover: true });
    await this.call('Page.enable');
    await this.call('DOM.enable');
    await this.call('Accessibility.enable').catch(() => undefined);
    // A headless page never has the window's focus; without this, focus rings and the
    // page's own idea of which element is focused would never show.
    await this.call('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => undefined);
    await this.call('Emulation.setDeviceMetricsOverride', { width: VIEW.width, height: VIEW.height, deviceScaleFactor: 1, mobile: false });
    if (this.watched) await this.screencast(true);
  }

  /** Why the last connection was refused, told to the agent with the page. */
  private refused: string | null = null;
  private proxy: BrowserProxy | null = null;

  private onTarget(info: TargetInfo | undefined): void {
    if (!info || info.type !== 'page') return;
    if (info.targetId === this.targetId) {
      this.title = info.title ?? '';
      this.url = info.url ?? this.url;
      return;
    }
    // One page only: a pop-up or new tab opens in it instead.
    if (info.url && info.url !== 'about:blank') {
      void this.cdp?.send('Target.closeTarget', { targetId: info.targetId }).catch(() => undefined);
      if (/^https?:/.test(info.url)) void this.call('Page.navigate', { url: info.url }).catch(() => undefined);
    }
  }

  private call(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    if (!this.cdp) return Promise.reject(new Error('The browser is not running.'));
    return this.cdp.send(method, params, this.session);
  }

  private end(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.ackTimer) clearTimeout(this.ackTimer);
    this.proxy?.close();
    if (this.process && this.process.exitCode === null && this.process.pid !== undefined) {
      this.process.kill();
    } else {
      remove(this.dir);
      this.markExited();
    }
    this.emit({ open: false });
    this.onEnd();
  }

  get isClosed(): boolean {
    return this.closed;
  }

  close(): void {
    this.end();
  }

  /** Someone started or stopped watching. */
  async setWatched(watched: boolean): Promise<void> {
    if (this.watched === watched) return;
    this.watched = watched;
    if (this.session) await this.screencast(watched).catch(() => undefined);
  }

  /** The newest picture, for someone who just started watching. */
  current(): BrowserView {
    return this.lastFrame ? { ...this.lastFrame, url: this.url, title: this.title } : { open: true, url: this.url, title: this.title };
  }

  private async screencast(on: boolean): Promise<void> {
    if (on) await this.call('Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: VIEW.width, maxHeight: VIEW.height, everyNthFrame: 1 });
    else await this.call('Page.stopScreencast');
  }

  /** Lets the page finish what an action started: a navigation, a render. */
  private async settle(): Promise<void> {
    await wait(300);
    const until = Date.now() + 10_000;
    while (Date.now() < until) {
      try {
        const { result } = (await this.call('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true })) as { result: { value?: string } };
        if (result.value === 'complete') return await this.refreshInfo();
      } catch {
        // Between two pages: ask again.
      }
      await wait(200);
    }
  }

  /** The page's address and title, asked of the browser itself. */
  private async refreshInfo(): Promise<void> {
    const info = (await this.cdp?.send('Target.getTargetInfo', { targetId: this.targetId }).catch(() => null)) as { targetInfo?: TargetInfo } | null;
    if (info?.targetInfo) this.onTarget(info.targetInfo);
  }

  private async mouseClick(x: number, y: number): Promise<void> {
    await this.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await this.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }

  private async press(key: Key): Promise<void> {
    const { code, keyCode, text, key: name } = KEY_CODES[key];
    await this.call('Input.dispatchKeyEvent', { type: 'keyDown', key: name ?? key, code, windowsVirtualKeyCode: keyCode, ...(text ? { text } : {}) });
    await this.call('Input.dispatchKeyEvent', { type: 'keyUp', key: name ?? key, code, windowsVirtualKeyCode: keyCode });
  }

  private node(ref: string): number {
    const id = this.refs.get(ref);
    if (id === undefined) throw new Error(`There is no element ${ref} on the page now. Call browser_read for the current refs.`);
    return id;
  }

  async open(raw: string): Promise<void> {
    const url = webAddress(raw);
    const parsed = new URL(url);
    const decision = await this.decide(parsed.hostname, Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80)));
    if (!decision.ok) throw new Error(decision.reason);
    const result = (await this.call('Page.navigate', { url })) as { errorText?: string };
    if (result.errorText) throw new Error(`Could not open ${url}: ${result.errorText}.`);
    await this.settle();
  }

  async back(): Promise<void> {
    const { currentIndex, entries } = (await this.call('Page.getNavigationHistory')) as { currentIndex: number; entries: Array<{ id: number }> };
    const previous = entries[currentIndex - 1];
    if (!previous) throw new Error('There is no page to go back to.');
    await this.call('Page.navigateToHistoryEntry', { entryId: previous.id });
    await this.settle();
  }

  async click(ref: string): Promise<void> {
    const backendNodeId = this.node(ref);
    await this.call('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => undefined);
    const { model } = (await this.call('DOM.getBoxModel', { backendNodeId })) as { model: { content: number[] } };
    const xs = [model.content[0]!, model.content[2]!, model.content[4]!, model.content[6]!];
    const ys = [model.content[1]!, model.content[3]!, model.content[5]!, model.content[7]!];
    await this.mouseClick(xs.reduce((a, b) => a + b) / 4, ys.reduce((a, b) => a + b) / 4);
    await this.settle();
  }

  async type(ref: string, text: string, submit: boolean): Promise<void> {
    await this.call('DOM.focus', { backendNodeId: this.node(ref) });
    // Replaces what the field held.
    const select = { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: process.platform === 'darwin' ? 4 : 2, commands: ['selectAll'] };
    await this.call('Input.dispatchKeyEvent', { type: 'keyDown', ...select });
    await this.call('Input.dispatchKeyEvent', { type: 'keyUp', ...select });
    if (text) await this.call('Input.insertText', { text });
    else await this.press('Backspace');
    if (submit) {
      await this.press('Enter');
      await this.settle();
    }
  }

  async key(key: Key): Promise<void> {
    await this.press(key);
    await this.settle();
  }

  async screenshot(): Promise<string> {
    const { data } = (await this.call('Page.captureScreenshot', { format: 'jpeg', quality: 70 })) as { data: string };
    return data;
  }

  /** The page as text: headings, text and everything to act on, each with a ref. */
  async read(): Promise<string> {
    const { nodes } = (await this.call('Accessibility.getFullAXTree')) as { nodes: AxNode[] };
    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    this.refs = new Map();
    const lines: string[] = [];
    let size = 0;
    let cut = false;
    const add = (line: string) => {
      if (cut) return;
      if (lines.length >= MAX_LINES || size + line.length > MAX_TEXT) {
        cut = true;
        return;
      }
      if (lines[lines.length - 1] === line) return;
      lines.push(line);
      size += line.length + 1;
    };
    const visit = (node: AxNode | undefined): void => {
      if (!node || cut) return;
      const role = node.role?.value ?? '';
      const name = String(node.name?.value ?? '').trim();
      if (!node.ignored) {
        if (ACTIONABLE.has(role) && node.backendDOMNodeId !== undefined) {
          const ref = `e${this.refs.size + 1}`;
          this.refs.set(ref, node.backendDOMNodeId);
          const value = node.value?.value;
          const checked = node.properties?.find((p) => p.name === 'checked')?.value.value;
          const disabled = node.properties?.find((p) => p.name === 'disabled')?.value.value === true;
          const focused = node.properties?.find((p) => p.name === 'focused')?.value.value === true;
          // Where a link goes, so an agent need not click it to find out.
          const target = role === 'link' ? plain(node.properties?.find((p) => p.name === 'url')?.value.value) : '';
          add(
            `[${ref}] ${role}${name ? ` ${quoted(name)}` : ''}${target ? ` -> ${target.slice(0, 300)}` : ''}${plain(value) !== '' ? ` = ${quoted(plain(value))}` : ''}${plain(checked) !== '' ? ` (checked: ${plain(checked)})` : ''}${disabled ? ' (disabled)' : ''}${focused ? ' (focused)' : ''}`,
          );
        } else if (role === 'heading' && name) {
          const level = Number(node.properties?.find((p) => p.name === 'level')?.value.value ?? 2);
          add(`${'#'.repeat(Math.min(Math.max(level, 1), 6))} ${name}`);
        } else if ((role === 'image' || role === 'img') && name) {
          add(`image ${quoted(name)}`);
        } else if (role === 'StaticText' && name) {
          add(name.replace(/\s+/g, ' ').slice(0, 400));
        }
        if (LEAF.has(role)) return;
      }
      for (const child of node.childIds ?? []) visit(byId.get(child));
    };
    visit(nodes[0]);
    const refused = this.refused;
    this.refused = null;
    const head = `Title: ${this.title || '(none)'}\nAddress: ${this.url}${refused ? `\nRefused: ${refused}` : ''}`;
    return `${head}\n\n${lines.join('\n') || '(The page shows nothing to read.)'}${cut ? '\n\n(The page goes on; this is the first part.)' : ''}`;
  }

  /** The person's own click, scroll or typing, in the same page the agent uses. */
  async owner(input: OwnerInput): Promise<void> {
    const width = this.lastFrame?.width ?? VIEW.width;
    const height = this.lastFrame?.height ?? VIEW.height;
    switch (input.kind) {
      case 'click':
        return this.mouseClick(input.x * width, input.y * height);
      case 'wheel':
        await this.call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: input.x * width, y: input.y * height, deltaX: 0, deltaY: input.dy });
        return;
      case 'text':
        await this.call('Input.insertText', { text: input.text });
        return;
      case 'key':
        return this.press(input.key);
      case 'back':
        return this.back();
      case 'open':
        return this.open(input.url);
    }
  }
}

interface TargetInfo {
  targetId: string;
  type: string;
  url?: string;
  title?: string;
}

const Open = z.object({ url: z.string().min(1).max(2000) });
const Ref = z.object({ ref: z.string().min(1).max(20) });
const Type = z.object({ ref: z.string().min(1).max(20), text: z.string().max(20_000), submit: z.boolean().default(false) });
const Press = z.object({ key: z.enum(KEYS) });

export interface BrowserSummary {
  projectId: string;
  agentId: string;
  url: string;
  title: string;
  startedAt: string;
}

/**
 * The agents' browsers on this node: started when an agent first uses one, closed after a
 * while unused and unwatched, at most four at once.
 */
export class AgentBrowsers {
  private found: FoundBrowser | null | undefined;
  private readonly browsers = new Map<string, AgentBrowser>();
  private readonly starting = new Map<string, Promise<AgentBrowser>>();
  private readonly viewers = new Map<string, Set<(view: BrowserView) => void>>();
  private readonly sweep: NodeJS.Timeout;
  private readonly changed = new Set<() => void>();

  constructor(
    private readonly dir: string,
    private readonly decide: Decide,
    private readonly find: () => FoundBrowser | null = () => findBrowser(),
  ) {
    remove(dir);
    this.sweep = setInterval(() => this.closeIdle(), 60_000);
    this.sweep.unref();
  }

  /** The browser that would be used, or null when none is installed. */
  available(): FoundBrowser | null {
    if (this.found === undefined) this.found = this.find();
    return this.found;
  }

  onChange(listener: () => void): () => void {
    this.changed.add(listener);
    return () => this.changed.delete(listener);
  }

  private notify(): void {
    for (const listener of this.changed) listener();
  }

  list(): BrowserSummary[] {
    return [...this.browsers.entries()].map(([key, browser]) => {
      const [projectId = '', agentId = ''] = key.split(':');
      return { projectId, agentId, url: browser.url, title: browser.title, startedAt: browser.startedAt };
    });
  }

  private key(projectId: string, agentId: string): string {
    return `${projectId}:${agentId}`;
  }

  private async get(projectId: string, agentId: string): Promise<AgentBrowser> {
    const key = this.key(projectId, agentId);
    const running = this.browsers.get(key);
    if (running && !running.isClosed) return running;
    const pending = this.starting.get(key);
    if (pending) return pending;
    const found = this.available();
    if (!found) throw new Error('No Chrome, Chromium, Edge or Brave is installed on this computer, so there is no browser to use.');
    const start = (async () => {
      // Room for one more: the one used longest ago goes.
      while (this.browsers.size >= MAX_BROWSERS) {
        const oldest = [...this.browsers.values()].sort((a, b) => a.lastUsed - b.lastUsed)[0];
        oldest?.close();
      }
      const browser = new AgentBrowser(
        found,
        join(this.dir, `${projectId}-${agentId}`.replace(/[^A-Za-z0-9_-]/g, '')),
        (view) => {
          for (const viewer of this.viewers.get(key) ?? []) viewer(view);
        },
        () => {
          if (this.browsers.get(key) === browser) this.browsers.delete(key);
          this.notify();
        },
        this.decide,
      );
      if (this.viewers.get(key)?.size) await browser.setWatched(true);
      try {
        await browser.start();
      } catch (error) {
        browser.close();
        throw new Error(`The browser did not start: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
      this.browsers.set(key, browser);
      this.notify();
      return browser;
    })();
    this.starting.set(key, start);
    try {
      return await start;
    } finally {
      this.starting.delete(key);
    }
  }

  /** One of the browser tools an agent called. */
  async tool(projectId: string, agentId: string, name: string, args: unknown): Promise<BrowserToolResult> {
    try {
      if (name === 'browser_close') {
        await this.close(projectId, agentId);
        return { ok: true, text: 'The browser is closed.' };
      }
      const browser = await this.get(projectId, agentId);
      browser.lastUsed = Date.now();
      switch (name) {
        case 'browser_open':
          await browser.open(Open.parse(args).url);
          return { ok: true, text: await browser.read() };
        case 'browser_read':
          return { ok: true, text: await browser.read() };
        case 'browser_click':
          await browser.click(Ref.parse(args).ref);
          return { ok: true, text: await browser.read() };
        case 'browser_type': {
          const { ref, text, submit } = Type.parse(args);
          await browser.type(ref, text, submit);
          return { ok: true, text: submit ? await browser.read() : 'Typed. Call browser_read to see the page.' };
        }
        case 'browser_press':
          await browser.key(Press.parse(args).key);
          return { ok: true, text: 'Pressed. Call browser_read to see the page.' };
        case 'browser_back':
          await browser.back();
          return { ok: true, text: await browser.read() };
        case 'browser_screenshot':
          return { ok: true, text: `A picture of ${browser.url}.`, image: { data: await browser.screenshot(), mimeType: 'image/jpeg' } };
        default:
          return { ok: false, text: `Unknown browser tool "${name}".` };
      }
    } catch (error) {
      if (error instanceof z.ZodError) return { ok: false, text: `Wrong arguments: ${z.prettifyError(error)}` };
      return { ok: false, text: error instanceof Error ? error.message : String(error) };
    } finally {
      this.notify();
    }
  }

  /** Follows one agent's browser: a picture now, then each new one; `open: false` when there is none. */
  watch(projectId: string, agentId: string, onView: (view: BrowserView) => void): () => void {
    const key = this.key(projectId, agentId);
    let set = this.viewers.get(key);
    if (!set) {
      set = new Set();
      this.viewers.set(key, set);
    }
    set.add(onView);
    const browser = this.browsers.get(key);
    if (browser) {
      onView(browser.current());
      void browser.setWatched(true);
    } else {
      onView({ open: false });
    }
    return () => {
      set.delete(onView);
      if (set.size) return;
      this.viewers.delete(key);
      void this.browsers.get(key)?.setWatched(false);
    };
  }

  /** The person's click or typing. Fails when the agent has no browser open. */
  async input(projectId: string, agentId: string, input: OwnerInput): Promise<void> {
    const browser = this.browsers.get(this.key(projectId, agentId));
    if (!browser) throw new Error('That agent has no browser open.');
    browser.lastUsed = Date.now();
    await browser.owner(input);
  }

  /** Closes one agent's browser, and settles when it is gone. */
  async close(projectId: string, agentId: string): Promise<void> {
    const browser = this.browsers.get(this.key(projectId, agentId));
    if (!browser) return;
    browser.close();
    await Promise.race([browser.exited, wait(5000)]);
  }

  closeProject(projectId: string): void {
    for (const [key, browser] of this.browsers) if (key.startsWith(`${projectId}:`)) browser.close();
  }

  private closeIdle(): void {
    const now = Date.now();
    for (const [key, browser] of this.browsers) if (now - browser.lastUsed > IDLE_MS && !this.viewers.get(key)?.size) browser.close();
  }

  /** Closes every browser, and settles when their processes are gone. */
  async closeAll(): Promise<void> {
    clearInterval(this.sweep);
    const all = [...this.browsers.values()];
    for (const browser of all) browser.close();
    await Promise.all(all.map((b) => Promise.race([b.exited, wait(5000)])));
  }
}
