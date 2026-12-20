import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { confine, confinedEnv, type SandboxPolicy } from '../sandbox.js';
import type { EngineEvent, EngineTurn, PermissionAsk, TurnResult } from './types.js';

/** How long the server may take to say where it listens. */
const START_MS = 60_000;
const KILL_AFTER_MS = 3000;
const GROUP = process.platform !== 'win32';
const STDERR_TAIL = 2000;

export interface ServerTurn {
  command: string;
  cwd: string;
  env: Record<string, string>;
  sandbox: SandboxPolicy | null;
  prompt: string;
  resumeRef: string | null;
  /** `provider/model`, or null for the engine's default. */
  model: string | null;
  effort: string | null;
  ask: (request: PermissionAsk) => Promise<{ allow: boolean; reason: string | null }>;
  /** Reads lines in `opencode run --format json`'s shape: the server's parts are fed to it as such. */
  reader: (raw: unknown, emit: (event: EngineEvent) => void) => TurnResult | void;
}

interface Part {
  id?: string;
  type?: string;
  sessionID?: string;
  messageID?: string;
  state?: { status?: string };
}

/**
 * Whether a request would reach the server that runs this turn, and so could answer requests
 * itself. The password is in the server's environment, which OpenCode passes to every command it
 * runs, so an agent can read it; a command that names it, the variable or the server's address is
 * refused without asking anyone.
 */
export function touchesServer(request: PermissionAsk, password: string, address: string): boolean {
  const text = JSON.stringify(request.input);
  return text.includes(password) || /OPENCODE_SERVER_(PASSWORD|USERNAME)/.test(text) || text.includes(address) || text.includes(address.replace('127.0.0.1', 'localhost'));
}

/**
 * One turn through `opencode serve`, so OpenCode can stop and ask: `opencode run` refuses every
 * request it would have to ask about, even attached to a server. A server of its own for each
 * turn, on 127.0.0.1 with a fresh password, inside the turn's sandbox. Its requests go to the
 * owner through `ask`; an answer that did not come from here stops the turn.
 */
export function runServerTurn(spec: ServerTurn): EngineTurn {
  const listeners: ((event: EngineEvent) => void)[] = [];
  const emit = (event: EngineEvent): void => {
    for (const listener of listeners) listener(event);
  };
  const password = randomBytes(24).toString('base64url');
  const auth = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
  const serve = ['serve', '--port', '0', '--hostname', '127.0.0.1'];
  // The password reaches OpenCode on its standard input, through a shell that then becomes
  // OpenCode: never in the environment of the sandbox's first process, which the agent's
  // commands can read in /proc. Inside OpenCode, Warsha's plugin takes it out again (see
  // SERVER_GUARD in opencode.ts). Windows has no such shell, so there it stays in the environment.
  const piped = process.platform !== 'win32';
  const command = piped ? '/bin/sh' : spec.command;
  const args = piped ? ['-c', 'IFS= read -r OPENCODE_SERVER_PASSWORD && export OPENCODE_SERVER_PASSWORD && exec "$@"', 'opencode', spec.command, ...serve] : serve;
  const target = spec.sandbox ? confine(command, args, spec.cwd, spec.sandbox) : { command, args };
  const child = spawn(target.command, target.args, {
    cwd: spec.cwd,
    env: { ...(spec.sandbox ? confinedEnv(process.env) : process.env), ...spec.env, ...(piped ? {} : { OPENCODE_SERVER_PASSWORD: password }) },
    stdio: [piped ? 'pipe' : 'ignore', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    detached: GROUP,
  });
  if (piped) {
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(`${password}\n`);
  }
  const signal = (name: NodeJS.Signals): void => {
    if (GROUP && child.pid !== undefined) {
      try {
        process.kill(-child.pid, name);
        return;
      } catch {
        // Not leading its group yet.
      }
    }
    child.kill(name);
  };

  let base: string | null = null;
  let session: string | null = null;
  let interrupted = false;
  let stopped: string | null = null;
  let finished = false;
  let result: TurnResult | null = null;
  let stderr = '';
  const events = new AbortController();
  const ours = new Set<string>();

  let finish: (outcome: TurnResult) => void = () => undefined;
  const done = new Promise<TurnResult>((resolve) => {
    finish = (outcome) => {
      if (finished) return;
      finished = true;
      events.abort();
      signal('SIGTERM');
      setTimeout(() => signal('SIGKILL'), KILL_AFTER_MS).unref();
      resolve(outcome);
    };
  });
  const fail = (error: string): void => finish({ outcome: 'failed', error, usage: result?.usage ?? null });

  const api = async (method: string, path: string, body?: unknown): Promise<Response> => {
    const url = new URL(path, base!);
    url.searchParams.set('directory', spec.cwd);
    return fetch(url, { method, headers: { authorization: auth, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  };

  // Text and thinking arrive as they grow; they are sent once, whole, when the step moves on.
  const growing = new Map<string, Part>();
  const flush = (): void => {
    for (const part of growing.values()) feed({ type: part.type === 'reasoning' ? 'reasoning' : 'text', part });
    growing.clear();
  };
  const toolsSent = new Set<string>();
  // The person's own message comes back as parts too; only the assistant's are the agent's.
  const fromPerson = new Set<string>();
  /**
   * What the server is asked to do besides this turn. Anyone holding its password (which the
   * agent's commands can read) could send it more: a message, a shell command, a new session.
   * The turn's own prompt is one message in its session; a subagent is one session and one
   * message per `task` call. Anything beyond that did not come from Warsha, and stops the turn.
   */
  let promptedAt = Number.POSITIVE_INFINITY;
  let ownPrompt: string | null = null;
  const taskCalls = new Set<string>();
  const childSessions = new Set<string>();
  const childPrompts = new Set<string>();
  const foreign = (what: string): void => {
    if (finished) return;
    stopped = `${what} did not come from Warsha, so the turn was stopped. Check what this agent ran.`;
    if (session) void api('POST', `/session/${encodeURIComponent(session)}/abort`).catch(() => null);
    fail(stopped);
  };
  const feed = (line: Record<string, unknown>): void => {
    try {
      // The session was announced when it was made, so lines carry no session id here.
      const final = spec.reader(line, emit);
      if (final) result = final;
    } catch (error) {
      emit({ type: 'item', item: { kind: 'notice', text: `Could not read the engine's output: ${String(error)}` } });
    }
  };

  const onPermission = async (request: { id?: unknown; permission?: unknown; patterns?: unknown; metadata?: unknown }): Promise<void> => {
    if (typeof request.id !== 'string') return;
    const id = request.id;
    const metadata = (request.metadata && typeof request.metadata === 'object' ? request.metadata : {}) as Record<string, unknown>;
    const file = metadata.filepath ?? metadata.filePath;
    // A diff from the changed lines on: its header only repeats the file's path.
    if (typeof metadata.diff === 'string' && metadata.diff.includes('@@')) metadata.diff = metadata.diff.slice(metadata.diff.indexOf('@@'));
    const ask: PermissionAsk = {
      tool: typeof request.permission === 'string' ? request.permission : 'tool',
      input: { ...metadata, ...(typeof file === 'string' ? { file_path: file } : {}), ...(Array.isArray(request.patterns) && !metadata.command ? { patterns: request.patterns } : {}) },
    };
    let decision: { allow: boolean; reason: string | null };
    if (touchesServer(ask, password, base!)) {
      decision = { allow: false, reason: 'Refused by Warsha: this would reach the server that runs this turn.' };
      emit({ type: 'item', item: { kind: 'notice', text: `Warsha refused a ${ask.tool} request that would reach the server running this turn.` } });
    } else {
      decision = await spec.ask(ask);
    }
    if (finished) return;
    ours.add(id);
    const answer = await api('POST', `/permission/${encodeURIComponent(id)}/reply`, decision.allow ? { reply: 'once' } : { reply: 'reject', message: decision.reason ?? 'The owner did not allow this.' }).catch(() => null);
    if (answer && !answer.ok) ours.delete(id);
  };

  const onEvent = (event: { type?: string; properties?: Record<string, unknown> }): void => {
    const props = event.properties ?? {};
    switch (event.type) {
      case 'session.created': {
        const info = (props.info ?? {}) as { id?: unknown };
        const id = typeof info.id === 'string' ? info.id : null;
        // Before the turn's own session is known, only Warsha has spoken to the server.
        if (!id || session === null || id === session || childSessions.has(id)) return;
        childSessions.add(id);
        if (childSessions.size > taskCalls.size) foreign('A new session on the turn’s server');
        return;
      }
      case 'session.updated': {
        const info = (props.info ?? {}) as { id?: unknown; permission?: unknown };
        // Warsha never sets a session's own rules; they would loosen the turn's.
        if (info.id === session && info.permission !== undefined && JSON.stringify(info.permission) !== '[]' && JSON.stringify(info.permission) !== '{}') foreign('A change to the session’s rules');
        return;
      }
      case 'message.updated': {
        const info = (props.info ?? {}) as { id?: unknown; role?: unknown; sessionID?: unknown; time?: { created?: unknown } };
        if (info.role !== 'user' || typeof info.id !== 'string') return;
        fromPerson.add(info.id);
        const created = typeof info.time?.created === 'number' ? info.time.created : Date.now();
        if (created < promptedAt) return;
        if (info.sessionID === session) {
          if (ownPrompt === null) ownPrompt = info.id;
          else if (info.id !== ownPrompt) foreign('A second message or shell command on the turn’s session');
        } else if (!childPrompts.has(info.id)) {
          childPrompts.add(info.id);
          if (childPrompts.size > taskCalls.size) foreign('A message to a subagent’s session');
        }
        return;
      }
      case 'message.part.updated': {
        const part = (props.part ?? {}) as Part;
        if (part.type === 'tool' && (part as { tool?: unknown }).tool === 'task' && part.id) taskCalls.add(part.id);
        if (part.sessionID !== session || !part.id || (part.messageID !== undefined && fromPerson.has(part.messageID))) return;
        if (part.type === 'text' || part.type === 'reasoning') {
          growing.set(part.id, part);
        } else if (part.type === 'tool') {
          const status = part.state?.status;
          if ((status === 'completed' || status === 'error') && !toolsSent.has(part.id)) {
            toolsSent.add(part.id);
            flush();
            feed({ type: 'tool_use', part });
          }
        } else if (part.type === 'step-finish') {
          flush();
          feed({ type: 'step_finish', part });
        }
        return;
      }
      case 'permission.asked':
        void onPermission(props).catch((error: unknown) => fail(`A permission request could not be answered: ${String(error)}`));
        return;
      case 'permission.replied': {
        const id = props.requestID;
        if (typeof id === 'string' && !ours.has(id)) foreign('An answer to a permission request');
        return;
      }
      case 'session.error':
        if (props.sessionID !== undefined && props.sessionID !== session) return;
        flush();
        feed({ type: 'error', error: props.error });
        if (interrupted) finish({ outcome: 'interrupted', error: null, usage: result?.usage ?? null });
        else if (result) finish(result);
        return;
      case 'session.idle':
        if (props.sessionID !== session) return;
        flush();
        if (interrupted) return finish({ outcome: 'interrupted', error: null, usage: result?.usage ?? null });
        return finish(result ?? { outcome: 'failed', error: 'OpenCode stopped without finishing.', usage: null });
    }
  };

  const listen = async (): Promise<void> => {
    const response = await api('GET', '/event');
    if (!response.ok || !response.body) throw new Error(`OpenCode's server would not send its events (${response.status}).`);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    let resolveOpen: () => void = () => undefined;
    const opened = new Promise<void>((resolve) => (resolveOpen = resolve));
    void (async () => {
      try {
        for (;;) {
          const { value, done: ended } = await reader.read();
          if (ended) break;
          buffer += value;
          let cut = buffer.indexOf('\n\n');
          while (cut !== -1) {
            const block = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            const data = block
              .split('\n')
              .filter((l) => l.startsWith('data:'))
              .map((l) => l.slice(5).trimStart())
              .join('\n');
            if (data) {
              try {
                const parsed = JSON.parse(data) as { type?: string; properties?: Record<string, unknown> };
                if (parsed.type === 'server.connected') resolveOpen();
                onEvent(parsed);
              } catch {
                // Not an event.
              }
            }
            cut = buffer.indexOf('\n\n');
          }
        }
      } catch {
        // Closed when the turn ends.
      }
      if (!finished) fail(stopped ?? 'OpenCode stopped sending its events.');
    })();
    await Promise.race([opened, new Promise<void>((resolve) => setTimeout(resolve, 5000))]);
  };

  const begin = async (): Promise<void> => {
    await listen();
    if (spec.resumeRef) {
      session = spec.resumeRef;
    } else {
      const created = await api('POST', '/session', {});
      const body = (await created.json().catch(() => ({}))) as { id?: unknown };
      if (!created.ok || typeof body.id !== 'string') throw new Error(`OpenCode would not start a session (${created.status}).`);
      session = body.id;
    }
    emit({ type: 'session', ref: session });
    // A little early, for a server clock a moment behind this one.
    promptedAt = Date.now() - 5000;
    const slash = spec.model ? spec.model.indexOf('/') : -1;
    const sent = await api('POST', `/session/${encodeURIComponent(session)}/prompt_async`, {
      parts: [{ type: 'text', text: spec.prompt }],
      ...(spec.model && slash > 0 ? { model: { providerID: spec.model.slice(0, slash), modelID: spec.model.slice(slash + 1) } } : {}),
      ...(spec.effort ? { variant: spec.effort } : {}),
    });
    if (!sent.ok) throw new Error(`OpenCode refused the message (${sent.status}): ${(await sent.text().catch(() => '')).slice(0, 300)}`);
  };

  let out = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    if (base !== null) return;
    out = (out + chunk).slice(-4000);
    const found = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(out);
    if (!found) return;
    base = found[1]!;
    void begin().catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-STDERR_TAIL);
  });
  child.on('error', (error) => fail(`The engine could not be started: ${error.message}`));
  child.on('exit', (code, sig) => {
    if (interrupted) return finish({ outcome: 'interrupted', error: null, usage: result?.usage ?? null });
    fail(`The engine stopped without finishing: ${stderr.trim() || (sig ? `stopped by ${sig}` : `exit code ${code ?? 'unknown'}`)}`);
  });
  setTimeout(() => {
    if (base === null) fail(`OpenCode's server did not start within ${START_MS / 1000} seconds. ${stderr.trim()}`.trim());
  }, START_MS).unref();

  return {
    onEvent: (listener) => listeners.push(listener),
    interrupt() {
      if (interrupted || finished) return;
      interrupted = true;
      if (base && session) void api('POST', `/session/${encodeURIComponent(session)}/abort`).catch(() => null);
      // If it does not stop by itself, the server goes.
      setTimeout(() => finish({ outcome: 'interrupted', error: null, usage: result?.usage ?? null }), KILL_AFTER_MS).unref();
    },
    done,
  };
}
