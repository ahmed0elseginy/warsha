import { execFile, spawn } from 'node:child_process';
import type { EngineEvent, EngineTurn, TurnResult } from './types.js';

export interface LineProcess {
  command: string;
  /** Always an array. Nothing here is ever passed through a shell. */
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  stdin: string;
  /**
   * Turns one line of the engine's output into events, and into the final result when the
   * line carries it.
   */
  onLine(line: unknown, emit: (event: EngineEvent) => void): TurnResult | void;
}

const KILL_AFTER_MS = 5000;
const STDERR_TAIL = 2000;

/** Runs an engine that prints one JSON object per line, as a turn. */
export function runLineProcess(spec: LineProcess): EngineTurn {
  const listeners: ((event: EngineEvent) => void)[] = [];
  const emit = (event: EngineEvent): void => {
    for (const listener of listeners) listener(event);
  };
  let interrupted = false;
  let result: TurnResult | null = null;
  let stderr = '';

  const child = spawn(spec.command, spec.args, {
    cwd: spec.cwd,
    env: { ...process.env, ...spec.env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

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
    child.on('close', (code, signal) => {
      if (buffer !== '') handle(buffer);
      if (interrupted) return resolve({ outcome: 'interrupted', error: null, usage: result?.usage ?? null });
      if (result) return resolve(result);
      const detail = stderr.trim() || (signal ? `stopped by ${signal}` : `exit code ${code ?? 'unknown'}`);
      resolve({ outcome: 'failed', error: `The engine stopped without finishing: ${detail}`, usage: null });
    });
    // The prompt goes in on stdin so that it never appears in a process list.
    child.stdin.on('error', () => undefined);
    child.stdin.end(spec.stdin);
  });

  return {
    onEvent: (listener) => listeners.push(listener),
    interrupt() {
      if (interrupted || child.exitCode !== null) return;
      interrupted = true;
      child.kill('SIGTERM');
      setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL');
      }, KILL_AFTER_MS).unref();
    },
    done,
  };
}

/** Runs `<command> --version` and returns the first line, or null when it cannot run. */
export function versionOf(command: string, args: string[] = ['--version']): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 10_000, windowsHide: true }, (error, stdout) => {
      resolve(error ? null : (stdout.trim().split('\n')[0] ?? null));
    });
  });
}
