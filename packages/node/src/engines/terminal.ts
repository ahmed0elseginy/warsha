import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';

export interface TerminalLaunch {
  command: string;
  args: string[];
}

/**
 * Terminals tried on Linux, in order, with how each is told to run a command. The first that is
 * installed is used. `$TERMINAL` comes first when it names one of these.
 */
const LINUX: { bin: string; run: (argv: string[]) => string[] }[] = [
  { bin: 'x-terminal-emulator', run: (argv) => ['-e', ...argv] },
  { bin: 'ptyxis', run: (argv) => ['--new-window', '--', ...argv] },
  { bin: 'gnome-terminal', run: (argv) => ['--', ...argv] },
  { bin: 'konsole', run: (argv) => ['-e', ...argv] },
  { bin: 'xfce4-terminal', run: (argv) => ['-x', ...argv] },
  { bin: 'kgx', run: (argv) => ['-e', ...argv] },
  { bin: 'kitty', run: (argv) => argv },
  { bin: 'alacritty', run: (argv) => ['-e', ...argv] },
  { bin: 'wezterm', run: (argv) => ['start', '--', ...argv] },
  { bin: 'foot', run: (argv) => argv },
  { bin: 'xterm', run: (argv) => ['-e', ...argv] },
];

/** Single-quoted for a POSIX shell. */
const sh = (word: string): string => `'${word.replace(/'/g, `'\\''`)}'`;

/**
 * How to open a terminal window that runs `argv` and stays open afterwards, so the person can read
 * what it said. Null when no terminal is known on this system. Pure, for tests.
 */
export function terminalLaunch(platform: NodeJS.Platform, argv: string[], installed: (bin: string) => boolean, preferred?: string): TerminalLaunch | null {
  if (platform === 'win32') {
    // `start` opens a new console window; its first quoted argument is the window's title.
    return { command: 'cmd.exe', args: ['/d', '/c', 'start', 'Warsha sign-in', 'cmd.exe', '/k', ...argv] };
  }
  const line = `${argv.map(sh).join(' ')}; echo; printf 'Press Enter to close this window. '; read _`;
  if (platform === 'darwin') {
    const script = line.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return { command: 'osascript', args: ['-e', `tell application "Terminal" to do script "${script}"`, '-e', 'tell application "Terminal" to activate'] };
  }
  const shell = ['sh', '-c', line];
  const order = preferred ? [...LINUX.filter((t) => t.bin === preferred), ...LINUX.filter((t) => t.bin !== preferred)] : LINUX;
  const found = order.find((t) => installed(t.bin));
  return found ? { command: found.bin, args: found.run(shell) } : null;
}

function onPath(bin: string): boolean {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    try {
      accessSync(join(dir, bin), constants.X_OK);
      return true;
    } catch {
      // Not in this folder.
    }
  }
  return false;
}

/**
 * Opens a terminal window on this computer running `argv`. Returns why it cannot, or null once the
 * window is being started. A failure after that (the terminal exits at once) goes to `onFail`.
 */
export function openTerminal(argv: string[], onFail: (problem: string) => void): string | null {
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    return 'Warsha runs without a desktop on this computer, so it cannot open a window there.';
  }
  const preferred = process.env.TERMINAL?.split('/').pop();
  const launch = terminalLaunch(process.platform, argv, onPath, preferred);
  if (!launch) return 'No terminal program was found on this computer.';
  const child = spawn(launch.command, launch.args, { detached: true, stdio: 'ignore', windowsHide: false });
  child.on('error', (error) => onFail(`The terminal could not be opened: ${error.message}`));
  // Some terminals hand the window to a running copy and exit at once with 0: that is fine.
  child.on('exit', (code) => {
    if (code !== 0 && code !== null) onFail(`The terminal (${launch.command}) closed at once with exit code ${code}.`);
  });
  child.unref();
  return null;
}
