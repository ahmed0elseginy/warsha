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

export interface WarshaDesktop {
  computer(): Promise<Computer>;
  setOpenAtLogin(on: boolean): Promise<Computer>;
  setPort(port: number): Promise<void>;
  showLogs(): Promise<string>;
}

export function desktop(): WarshaDesktop | null {
  return (window as unknown as { warshaDesktop?: WarshaDesktop }).warshaDesktop ?? null;
}
