import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { confine, confinedEnv, type SandboxPolicy } from '../sandbox.js';
import type { EngineEvent, EngineTurn, TurnResult } from './types.js';

export interface LineProcess {
  command: string;
  /** Always an array. Nothing here is ever passed through a shell. */
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  stdin: string;
  /** When set, the process runs confined to these places. */
  sandbox?: SandboxPolicy | null;
  /**
   * Turns one line of the engine's output into events, and into the final result when the
   * line carries it.
   */
  onLine(line: unknown, emit: (event: EngineEvent) => void): TurnResult | void;
}

const KILL_AFTER_MS = 5000;
/** After the process exits, how long its output may take to drain before the turn is closed anyway. */
const DRAIN_MS = 3000;
/** Own process group, so a stop reaches everything the engine started (not on Windows). */
const GROUP = process.platform !== 'win32';
const STDERR_TAIL = 2000;

export interface Launch {
  command: string;
  args: string[];
}

/** Programs already found behind a Windows command name. */
const found = new Map<string, Launch>();

/** What an npm `.cmd` file starts: a program of its own, or a script for Node.js. */
function readShim(shim: string, dirs: string[]): Launch | null {
  let text: string;
  try {
    text = readFileSync(shim, 'utf8');
  } catch {
    return null;
  }
  const targets = [...text.matchAll(/"%(?:~dp0|dp0%)\\([^"]+)"/g)].map((m) => m[1] ?? '').filter((t) => !/(^|\\)node\.exe$/i.test(t));
  const target = targets.at(-1);
  if (!target) return null;
  const file = join(dirname(shim), target);
  if (!existsSync(file)) return null;
  if (/\.exe$/i.test(file)) return { command: file, args: [] };
  if (!/\.[cm]?js$/i.test(file)) return null;
  const node = [dirname(shim), ...dirs].map((dir) => join(dir, 'node.exe')).find((candidate) => existsSync(candidate)) ?? process.execPath;
  return { command: node, args: [file] };
}

/**
 * What to start for an engine's command. On Windows a program installed with npm is a `.cmd`
 * file, which only a shell can start, and nothing here goes through a shell: the program that
 * file names is started instead. Elsewhere, and for a full path, the command is used as it is.
 */
export function resolveCommand(command: string, args: string[] = []): Launch {
  if (process.platform !== 'win32' || /[\\/]/.test(command) || /\.(exe|com)$/i.test(command)) return { command, args };
  let launch = found.get(command);
  if (!launch || !existsSync(launch.command)) {
    launch = undefined;
    const dirs = (process.env.PATH ?? '').split(';').filter((dir) => dir !== '');
    for (const dir of dirs) {
      const program = ['.exe', '.com'].map((ext) => join(dir, command + ext)).find((file) => existsSync(file));
      const shim = join(dir, `${command}.cmd`);
      launch = program ? { command: program, args: [] } : existsSync(shim) ? (readShim(shim, dirs) ?? undefined) : undefined;
      if (launch) break;
    }
    if (!launch) return { command, args };
    found.set(command, launch);
  }
  return { command: launch.command, args: [...launch.args, ...args] };
}

/**
 * Signals an engine and everything it started. Signalling only the first process is not
 * enough: a sandbox wrapper stopped in its first instant can leave the engine running, still
 * holding the output pipe, and the turn would never end. Windows has no process groups, so
 * there `taskkill` ends the whole tree, whichever signal was asked for.
 */
export function signalTree(child: ChildProcess, name: NodeJS.Signals): void {
  if (process.platform === 'win32') {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, (error) => {
      if (error) child.kill(name);
    });
    return;
  }
  if (child.pid !== undefined) {
    try {
      process.kill(-child.pid, name);
      return;
    } catch {
      // In its first instant the child may not lead its group yet: signal it directly.
    }
  }
  child.kill(name);
}

/** Runs an engine that prints one JSON object per line, as a turn. */
export function runLineProcess(spec: LineProcess): EngineTurn {
  const listeners: ((event: EngineEvent) => void)[] = [];
  const emit = (event: EngineEvent): void => {
    for (const listener of listeners) listener(event);
  };
  let interrupted = false;
  let result: TurnResult | null = null;
  let stderr = '';

  const target = spec.sandbox ? confine(spec.command, spec.args, spec.cwd, spec.sandbox) : resolveCommand(spec.command, spec.args);
  const child = spawn(target.command, target.args, {
    cwd: spec.cwd,
    env: { ...(spec.sandbox ? confinedEnv(process.env) : process.env), ...spec.env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    detached: GROUP,
  });

  const signal = (name: NodeJS.Signals): void => signalTree(child, name);

  const done = new Promise<TurnResult>((resolve) => {
    let buffer = '';
    const handle = (line: string): void => {
      const text = line.trim();
      if (text === '') return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        emit({ type: 'item', item: { kind: 'notice', text } });
        return;
      }
      try {
        const final = spec.onLine(parsed, emit);
        if (final) result = final;
      } catch (error) {
        emit({ type: 'item', item: { kind: 'notice', text: `Could not read the engine's output: ${String(error)}` } });
      }
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        handle(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_TAIL);
    });
    child.on('error', (error) => {
      resolve({ outcome: 'failed', error: `The engine could not be started: ${error.message}`, usage: null });
    });
    let finished = false;
    const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (finished) return;
      finished = true;
      if (buffer !== '') handle(buffer);
      if (interrupted) return resolve({ outcome: 'interrupted', error: null, usage: result?.usage ?? null });
      if (result) return resolve(result);
      const detail = stderr.trim() || (signal ? `stopped by ${signal}` : `exit code ${code ?? 'unknown'}`);
      resolve({ outcome: 'failed', error: `The engine stopped without finishing: ${detail}`, usage: null });
    };
    child.on('close', finish);
    child.on('exit', (code, sig) => {
      // The engine is done. Whatever it left running in its group goes too: what it printed
      // is already in the pipe and is still read.
      if (GROUP) signal('SIGKILL');
      // If something outside the group still holds the output open, give it a moment to
      // drain, then close the turn regardless.
      setTimeout(() => {
        if (finished) return;
        signal('SIGKILL');
        child.stdout.destroy();
        child.stderr.destroy();
        finish(code, sig);
      }, DRAIN_MS).unref();
    });
    // The prompt goes in on stdin so that it never appears in a process list.
    child.stdin.on('error', () => undefined);
    child.stdin.end(spec.stdin);
  });

  return {
    onEvent: (listener) => listeners.push(listener),
    interrupt() {
      if (interrupted) return;
      interrupted = true;
      signal('SIGTERM');
      // SIGKILL follows whatever happened to the first process, for anything still in its group.
      setTimeout(() => signal('SIGKILL'), KILL_AFTER_MS).unref();
    },
    done,
  };
}

/** Runs `<command> --version` and returns the first line, or null when it cannot run. */
export function versionOf(command: string, args: string[] = ['--version']): Promise<string | null> {
  return new Promise((resolve) => {
    const launch = resolveCommand(command, args);
    execFile(launch.command, launch.args, { timeout: 10_000, windowsHide: true }, (error, stdout) => {
      resolve(error ? null : (stdout.trim().split('\n')[0] ?? null));
    });
  });
}
