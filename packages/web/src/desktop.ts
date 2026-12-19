/** What the desktop app adds to the page. Absent in a browser, where none of it is possible. */
export interface Computer {
  openAtLogin: boolean;
  dataDir: string;
  port: number;
  logDir: string;
  /** False when the app uses a node started some other way, which it does not control. */
  ownNode: boolean;
  platform: string;
}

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
  canInstall: boolean;
  status: UpdateStatus;
}

export interface WarshaDesktop {
  computer(): Promise<Computer>;
  setOpenAtLogin(on: boolean): Promise<Computer>;
  setPort(port: number): Promise<void>;
  showLogs(): Promise<string>;
  /** Drops cached screens (not the pairing or any data) and reloads the window. */
  clearCache(): Promise<void>;
  /** Asks in a system dialog, then removes all of Warsha's data here and starts fresh. False when cancelled. */
  resetData(): Promise<boolean>;
  /** The system's folder dialog; null when the owner cancels it. */
  chooseFolder(): Promise<string | null>;
  updates(): Promise<Updates>;
  checkUpdates(): Promise<Updates>;
  /** Restarts into the downloaded update; asks first when agents are working. */
  installUpdate(): Promise<void>;
  /** The release's page on GitHub, in the browser; the list of releases without a version. */
  openReleases(version: string | null): Promise<void>;
  onUpdates(listener: (updates: Updates) => void): () => void;
}

export function desktop(): WarshaDesktop | null {
  return (window as unknown as { warshaDesktop?: WarshaDesktop }).warshaDesktop ?? null;
}
