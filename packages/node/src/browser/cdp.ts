import type { Readable, Writable } from 'node:stream';

type Listener = (params: Record<string, unknown>, sessionId: string | undefined) => void;

interface Pending {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

const CALL_MS = 30_000;
/**
 * The first answer of a browser just started. A cold start on Windows, with the virus scanner
 * reading Chrome, took close to 40 seconds on CI, so it gets longer than a call.
 */
export const START_MS = 90_000;

/**
 * The Chrome DevTools Protocol over the pipe Chrome opens with `--remote-debugging-pipe`:
 * JSON messages ended by a NUL byte. A pipe, not a port, so no other program on the
 * computer, and no agent, can reach the browser's controls.
 */
export class CdpPipe {
  private next = 1;
  private buffer = '';
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private closed = false;

  constructor(
    private readonly out: Writable,
    input: Readable,
    private readonly onClose: () => void,
  ) {
    input.setEncoding('utf8');
    input.on('data', (chunk: string) => this.read(chunk));
    input.on('close', () => this.end());
    input.on('error', () => this.end());
    out.on('error', () => this.end());
  }

  private read(chunk: string): void {
    this.buffer += chunk;
    let end = this.buffer.indexOf('\0');
    while (end !== -1) {
      const text = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      end = this.buffer.indexOf('\0');
      let message: { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { message?: string }; sessionId?: string };
      try {
        message = JSON.parse(text) as typeof message;
      } catch {
        continue;
      }
      if (typeof message.id === 'number') {
        const waiting = this.pending.get(message.id);
        if (!waiting) continue;
        this.pending.delete(message.id);
        clearTimeout(waiting.timer);
        if (message.error) waiting.reject(new Error(message.error.message ?? 'The browser refused that.'));
        else waiting.resolve(message.result ?? {});
      } else if (message.method) {
        for (const listener of this.listeners.get(message.method) ?? []) listener(message.params ?? {}, message.sessionId);
      }
    }
  }

  private end(): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiting of this.pending.values()) {
      clearTimeout(waiting.timer);
      waiting.reject(new Error('The browser closed.'));
    }
    this.pending.clear();
    this.onClose();
  }

  get isClosed(): boolean {
    return this.closed;
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string, limitMs = CALL_MS): Promise<Record<string, unknown>> {
    if (this.closed) return Promise.reject(new Error('The browser closed.'));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`The browser did not answer ${method} in time.`));
      }, limitMs);
      this.pending.set(id, { resolve, reject, timer });
      this.out.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }

  on(method: string, listener: Listener): () => void {
    let set = this.listeners.get(method);
    if (!set) {
      set = new Set();
      this.listeners.set(method, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }
}
