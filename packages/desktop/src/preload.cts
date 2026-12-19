// The only bridge between the pages and the desktop app. Each call is checked again in the
// main process against the page that made it.
// A sandboxed preload must be CommonJS, and this is how TypeScript writes a require there.
// eslint-disable-next-line @typescript-eslint/no-require-imports
import electron = require('electron');

const { contextBridge, ipcRenderer } = electron;
const call = (channel: string, ...args: unknown[]): Promise<unknown> => ipcRenderer.invoke(`desktop:${channel}`, ...args);

contextBridge.exposeInMainWorld('warshaDesktop', {
  computer: () => call('computer'),
  setOpenAtLogin: (on: boolean) => call('setOpenAtLogin', on === true),
  setPort: (port: number) => call('setPort', Number(port)),
  showLogs: () => call('showLogs'),
  clearCache: () => call('clearCache'),
  resetData: () => call('resetData'),
  chooseFolder: () => call('chooseFolder'),
  updates: () => call('updates'),
  checkUpdates: () => call('checkUpdates'),
  installUpdate: () => call('installUpdate'),
  openReleases: (version: string | null) => call('openReleases', typeof version === 'string' ? version : null),
  onUpdates: (listener: (updates: unknown) => void) => {
    const handler = (_event: unknown, updates: unknown) => listener(updates);
    ipcRenderer.on('desktop:updates', handler);
    return () => {
      ipcRenderer.removeListener('desktop:updates', handler);
    };
  },
  // The desktop app's own pages: the quit question and the page shown when Warsha cannot start.
  page: () => call('page'),
  retry: () => call('retry'),
  anotherPort: () => call('anotherPort'),
  confirmQuit: () => call('confirmQuit'),
  cancelQuit: () => call('cancelQuit'),
});
