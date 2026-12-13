import electronUpdater from 'electron-updater';

/** Where releases are published, and where the owner reads what changed or downloads a copy. */
export const RELEASES = 'https://github.com/ahmed0elseginy/warsha/releases';
const DAY = 24 * 60 * 60 * 1000;

/** What the Updates section in Settings, About shows. */
export type UpdateStatus =
  | { state: 'unavailable' }
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'current'; checkedAt: string }
  | { state: 'downloading'; version: string; percent: number }
  | { state: 'ready'; version: string }
  | { state: 'manual'; version: string }
  | { state: 'failed'; message: string; checkedAt: string };

export interface Updates {
  installed: string;
  installedAt: string | null;
  /** False for an installed copy that cannot replace itself: an unsigned Mac app, or the .deb. */
  canInstall: boolean;
  releases: string;
  status: UpdateStatus;
}

export interface UpdaterOptions {
  packaged: boolean;
  version: string;
  platform: NodeJS.Platform;
  appImage: string | undefined;
  /** When this version first ran here. */
  installedAt: string | null;
  log: (line: string) => void;
  onChange: (updates: Updates) => void;
}

/**
 * Checks GitHub Releases once a day and when the owner asks. Windows and the AppImage download
 * an update and install it when Warsha restarts; elsewhere the owner is told and offered the
 * download, since an unsigned Mac app and a .deb cannot replace themselves.
 */
export class Updater {
  private status: UpdateStatus;
  private timer: NodeJS.Timeout | null = null;
  readonly canInstall: boolean;

  constructor(private readonly options: UpdaterOptions) {
    this.canInstall = options.packaged && (options.platform === 'win32' || (options.platform === 'linux' && Boolean(options.appImage)));
    this.status = options.packaged ? { state: 'idle' } : { state: 'unavailable' };
  }

  get(): Updates {
    return { installed: this.options.version, installedAt: this.options.installedAt, canInstall: this.canInstall, releases: RELEASES, status: this.status };
  }

  start(): void {
    if (!this.options.packaged) return;
    const updater = electronUpdater.autoUpdater;
    updater.autoDownload = this.canInstall;
    updater.autoInstallOnAppQuit = this.canInstall;
    updater.allowPrerelease = false;
    updater.logger = { info: () => undefined, debug: () => undefined, warn: (m: unknown) => this.options.log(`updates: ${String(m)}`), error: (m: unknown) => this.options.log(`updates: ${String(m)}`) };
    updater.on('checking-for-update', () => this.set({ state: 'checking' }));
    updater.on('update-not-available', () => this.set({ state: 'current', checkedAt: new Date().toISOString() }));
    updater.on('update-available', (info: { version: string }) => this.set(this.canInstall ? { state: 'downloading', version: info.version, percent: 0 } : { state: 'manual', version: info.version }));
    updater.on('download-progress', (progress: { percent: number }) => {
      if (this.status.state === 'downloading') this.set({ ...this.status, percent: Math.round(progress.percent) });
    });
    updater.on('update-downloaded', (info: { version: string }) => this.set({ state: 'ready', version: info.version }));
    updater.on('error', (error: Error) => this.set({ state: 'failed', message: error.message.split('\n')[0] ?? 'The check failed.', checkedAt: new Date().toISOString() }));
    // Not at once: starting Warsha comes first.
    setTimeout(() => void this.check(), 30_000);
    this.timer = setInterval(() => void this.check(), DAY);
  }

  async check(): Promise<Updates> {
    if (!this.options.packaged) return this.get();
    // A downloaded update stays ready; checking again would only download it again.
    if (this.status.state === 'ready' || this.status.state === 'downloading' || this.status.state === 'checking') return this.get();
    try {
      await electronUpdater.autoUpdater.checkForUpdates();
    } catch (error) {
      this.set({ state: 'failed', message: error instanceof Error ? error.message.split('\n')[0] ?? '' : String(error), checkedAt: new Date().toISOString() });
    }
    return this.get();
  }

  /** Replaces this copy with the downloaded update, and starts it again when asked. The node is already stopped. */
  install(relaunch: boolean): void {
    if (this.status.state !== 'ready') return;
    electronUpdater.autoUpdater.quitAndInstall(true, relaunch);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private set(status: UpdateStatus): void {
    this.status = status;
    this.options.onChange(this.get());
  }
}
