import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';

export interface FoundBrowser {
  name: string;
  path: string;
}

const COMMANDS: Array<[string, string]> = [
  ['Chrome', 'google-chrome-stable'],
  ['Chrome', 'google-chrome'],
  ['Chromium', 'chromium'],
  ['Chromium', 'chromium-browser'],
  ['Edge', 'microsoft-edge-stable'],
  ['Edge', 'microsoft-edge'],
  ['Brave', 'brave-browser'],
  ['Brave', 'brave'],
];

const runnable = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

function onPath(command: string, env: NodeJS.ProcessEnv): string | null {
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const path = join(dir, command);
    if (runnable(path)) return path;
  }
  return null;
}

/**
 * A Chromium-based browser already installed on this computer, for the agent browser. None
 * is downloaded: without one the agent browser stays off. `WARSHA_BROWSER` names one
 * explicitly.
 */
export function findBrowser(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): FoundBrowser | null {
  const chosen = env.WARSHA_BROWSER;
  if (chosen) return runnable(chosen) ? { name: 'Browser', path: chosen } : null;
  if (platform === 'darwin') {
    const apps: Array<[string, string]> = [
      ['Chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
      ['Chromium', '/Applications/Chromium.app/Contents/MacOS/Chromium'],
      ['Edge', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
      ['Brave', '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'],
    ];
    for (const [name, path] of apps) if (runnable(path)) return { name, path };
    return null;
  }
  if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter((r): r is string => Boolean(r));
    const apps: Array<[string, string]> = [
      ['Chrome', 'Google\\Chrome\\Application\\chrome.exe'],
      ['Edge', 'Microsoft\\Edge\\Application\\msedge.exe'],
      ['Brave', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'],
    ];
    for (const [name, rest] of apps) {
      for (const root of roots) {
        const path = `${root}\\${rest}`;
        if (runnable(path)) return { name, path };
      }
    }
    return null;
  }
  for (const [name, command] of COMMANDS) {
    const path = onPath(command, env);
    if (path) return { name, path };
  }
  return null;
}
