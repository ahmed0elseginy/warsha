import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** What only the desktop app keeps. The node's own settings stay in its data folder. */
export interface DesktopSettings {
  version: 1;
  /** Start Warsha, without its window, when the owner logs in. Off until they turn it on. */
  openAtLogin: boolean;
  /** Which version of the app last ran, and since when: the date About shows. */
  installed: { version: string; since: string } | null;
}

export const DEFAULT_SETTINGS: DesktopSettings = { version: 1, openAtLogin: false, installed: null };

export function settingsFile(userData: string): string {
  return join(userData, 'desktop.json');
}

/** A missing or damaged file means the defaults; a damaged one is set aside, never overwritten in place. */
export function loadSettings(userData: string): DesktopSettings {
  const file = settingsFile(userData);
  if (!existsSync(file)) return { ...DEFAULT_SETTINGS };
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof raw === 'object' && raw !== null && (raw as { version?: unknown }).version === 1) {
      const { openAtLogin, installed } = raw as { openAtLogin?: unknown; installed?: { version?: unknown; since?: unknown } | null };
      const valid = typeof installed?.version === 'string' && typeof installed.since === 'string';
      return { version: 1, openAtLogin: openAtLogin === true, installed: valid ? { version: String(installed.version), since: String(installed.since) } : null };
    }
    throw new Error('unknown version');
  } catch {
    renameSync(file, `${file}.damaged-${Date.now()}`);
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(userData: string, settings: DesktopSettings): void {
  mkdirSync(userData, { recursive: true });
  const file = settingsFile(userData);
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(settings, null, 2)}\n`);
  renameSync(temp, file);
}

/**
 * Linux has no login items API in Electron: desktops start what is in ~/.config/autostart.
 * `--hidden` keeps the window closed; Warsha starts in the tray.
 */
export function autostartFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'autostart', 'warsha.desktop');
}

export function autostartEntry(executable: string): string {
  const quoted = /[\s"\\$`]/.test(executable) ? `"${executable.replace(/(["\\$`])/g, '\\$1')}"` : executable;
  return ['[Desktop Entry]', 'Type=Application', 'Name=Warsha', 'Comment=Start Warsha in the tray', `Exec=${quoted} --hidden`, 'X-GNOME-Autostart-enabled=true', ''].join('\n');
}

export function setLinuxAutostart(on: boolean, executable: string, env: NodeJS.ProcessEnv = process.env): void {
  const file = autostartFile(env);
  if (!on) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, autostartEntry(executable));
}

export const LOG_DAYS = 14;

/** Appends to one log file per day and keeps the last 14 days. */
export class LogFiles {
  constructor(
    readonly dir: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    mkdirSync(dir, { recursive: true });
  }

  write(line: string): void {
    const at = this.now();
    appendFileSync(join(this.dir, `warsha-${at.toISOString().slice(0, 10)}.log`), `${at.toISOString()} ${line.replace(/\s+$/, '')}\n`);
  }

  /** Removes log files older than `LOG_DAYS`. Returns how many were removed. */
  prune(): number {
    const limit = this.now().getTime() - LOG_DAYS * 24 * 60 * 60 * 1000;
    let removed = 0;
    for (const name of readdirSync(this.dir)) {
      if (!/^warsha-\d{4}-\d{2}-\d{2}\.log$/.test(name)) continue;
      const file = join(this.dir, name);
      if (statSync(file).mtimeMs < limit) {
        rmSync(file, { force: true });
        removed += 1;
      }
    }
    return removed;
  }
}
