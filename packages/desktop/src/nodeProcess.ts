import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { NodeClient, nodeUrl, type Identity } from '@warsha/client-runtime';
import { Config, files, LOCAL_PROOF_PATH, proofMatches, readLocalIdentity, readLocalProofSecret } from '@warsha/node/local';

/** How to run `warsha serve`: the program, its arguments and its environment. */
export interface NodeLaunch {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

export type NodeOutcome = { kind: 'ready'; port: number } | { kind: 'failed'; message: string; code: string | null; port: number };

export interface Reachable {
  port: number;
  identity: Identity;
}

/** The port the node is set to listen on, from its config file. */
export function configuredPort(dataDir: string, fallback: number): number {
  const file = files.config(dataDir);
  if (!existsSync(file)) return fallback;
  try {
    return Config.parse(JSON.parse(readFileSync(file, 'utf8'))).port;
  } catch {
    return fallback;
  }
}

/**
 * Whatever listens on the port must first prove it is this data folder's node, by answering a
 * challenge with the secret the node wrote there at its start. Only the owner can read that
 * file, so a program of another user that took the port cannot answer, and is never trusted.
 */
export async function provesItself(dataDir: string, port: number, timeoutMs = 1500): Promise<boolean> {
  let secret: string | null;
  try {
    secret = readLocalProofSecret(dataDir);
  } catch {
    return false;
  }
  if (!secret) return false;
  const nonce = randomBytes(32).toString('hex');
  try {
    const response = await fetch(`http://127.0.0.1:${port}${LOCAL_PROOF_PATH}?nonce=${nonce}`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    if (!response.ok) return false;
    return proofMatches(secret, port, nonce, (await response.text()).slice(0, 200));
  } catch {
    // Nothing listening, or not the node: the same as no proof.
    return false;
  }
}

/**
 * A node already running on this data folder (started from a terminal, say) proves itself,
 * then answers this computer's own key. The desktop app then uses it and leaves it running on
 * quit.
 */
export async function findRunningNode(dataDir: string, port: number, timeoutMs = 1500): Promise<Reachable | null> {
  if (!(await provesItself(dataDir, port, timeoutMs))) return null;
  let identity: Identity | null;
  try {
    identity = readLocalIdentity(dataDir);
  } catch {
    return null;
  }
  if (!identity) return null;
  const client = new NodeClient({ url: nodeUrl('127.0.0.1', port), identity, reconnect: { minMs: 60_000, maxMs: 60_000 } });
  client.connect();
  try {
    const answered = await Promise.race([
      client.whenReady().then(() => true),
      new Promise<boolean>((resolve) => {
        const stop = client.onStatus((status) => {
          if (status === 'offline' || status === 'rejected') {
            stop();
            resolve(false);
          }
        });
      }),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), timeoutMs)),
    ]);
    return answered ? { port, identity } : null;
  } finally {
    client.close();
  }
}

/** The first port from `from` on that nothing listens on, for "Use another port". */
export async function freePort(from: number, tries = 20): Promise<number | null> {
  for (let port = from; port < from + tries && port <= 65535; port += 1) {
    const free = await new Promise<boolean>((resolve) => {
      const server = createServer();
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
    });
    if (free) return port;
  }
  return null;
}

/**
 * The node as a child process. It reports one JSON line when it is ready or has failed, and
 * stops cleanly when asked over its IPC channel, on every system (a signal on Windows ends a
 * process without letting it close its databases).
 */
export class NodeProcess {
  private child: ChildProcess | null = null;
  private exitListeners = new Set<(code: number | null) => void>();

  constructor(
    private readonly launch: NodeLaunch,
    private readonly log: (line: string) => void,
  ) {}

  get running(): boolean {
    return this.child !== null;
  }

  /** Called when the node ends without being asked to: a crash, or a kill from outside. */
  onExit(listener: (code: number | null) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  start(port: number, timeoutMs = 60_000): Promise<NodeOutcome> {
    if (this.child) throw new Error('The node is already running.');
    const child = spawn(this.launch.command, [...this.launch.args, '--port', String(port)], {
      env: this.launch.env,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    });
    this.child = child;
    return new Promise<NodeOutcome>((resolve) => {
      let settled = false;
      let lastError = '';
      // A failed start is reported once the process has ended, so `running` is already false.
      let failure: NodeOutcome | null = null;
      const settle = (outcome: NodeOutcome): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(outcome);
      };
      const timer = setTimeout(() => {
        // A node that never reported is ended: left running, it would be in the way of the next try.
        if (this.child === child) this.child = null;
        child.kill();
        settle({ kind: 'failed', message: `The node did not report within ${timeoutMs / 1000} seconds.`, code: 'TIMEOUT', port });
      }, timeoutMs);
      let buffer = '';
      child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
        buffer += chunk;
        for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 1);
          this.log(`node: ${line}`);
          const report = parseReport(line);
          if (report?.ready) settle({ kind: 'ready', port: report.ready.port });
          if (report?.failed) failure = { kind: 'failed', message: report.failed.message, code: report.failed.code, port };
        }
      });
      child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
        for (const line of chunk.split('\n')) {
          if (line.trim() === '') continue;
          lastError = line;
          this.log(`node: ${line}`);
        }
      });
      child.once('error', (error) => {
        this.log(`node did not start: ${error.message}`);
        this.child = null;
        settle({ kind: 'failed', message: error.message, code: (error as NodeJS.ErrnoException).code ?? null, port });
      });
      child.once('exit', (code, signal) => {
        this.log(`node ended (${code ?? signal ?? 'unknown'})`);
        // `stop()` lets go of the child first; one still held here ended without being asked.
        const unasked = this.child === child;
        if (unasked) this.child = null;
        if (!settled) {
          settle(failure ?? { kind: 'failed', message: lastError || `The node ended with code ${code ?? signal}.`, code: null, port });
          return;
        }
        if (unasked) for (const listener of this.exitListeners) listener(code);
      });
    });
  }

  /** Asks the node to stop and waits; ends it after `timeoutMs` if it does not. */
  async stop(timeoutMs = 15_000): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.child = null;
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    if (child.connected) child.send('stop');
    else child.kill('SIGTERM');
    const timer = setTimeout(() => {
      this.log('node did not stop in time; ending it');
      child.kill('SIGKILL');
    }, timeoutMs);
    await exited;
    clearTimeout(timer);
  }
}

interface Report {
  ready?: { port: number };
  failed?: { message: string; code: string | null };
}

function parseReport(line: string): Report | null {
  if (!line.startsWith('{')) return null;
  try {
    const value = JSON.parse(line) as Report;
    if (value.ready && typeof value.ready.port === 'number') return { ready: { port: value.ready.port } };
    if (value.failed && typeof value.failed.message === 'string') {
      return { failed: { message: value.failed.message, code: typeof value.failed.code === 'string' ? value.failed.code : null } };
    }
  } catch {
    // Not a report line; it was logged above like any other.
  }
  return null;
}
