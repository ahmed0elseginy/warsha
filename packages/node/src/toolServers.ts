import { spawn } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { confine, confinedEnv, type SandboxPolicy } from './sandbox.js';

/** The MCP version Warsha speaks when it tests a server. */
const PROTOCOL = '2025-06-18';
const MAX_OUTPUT = 1024 * 1024;
const MAX_REQUEST = 4 * 1024 * 1024;
/** A server started with npx may download first. */
const LOCAL_TIMEOUT_MS = 90_000;
const REMOTE_TIMEOUT_MS = 20_000;

/**
 * Splits a command line into its words the way a shell would for plain quoting (single and
 * double quotes, backslash before a character), but nothing is expanded and no shell runs it:
 * `$HOME`, `*`, `;` and `|` stay as written.
 */
export function splitCommand(line: string, windows = process.platform === 'win32'): { argv: string[] } | { problem: string } {
  // On Windows a backslash is part of a path (C:\Users\me), so there it escapes only a quote.
  const escapes = (next: string | undefined): boolean => next !== undefined && (!windows || next === '"' || next === "'");
  const argv: string[] = [];
  let word = '';
  let inWord = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] ?? '';
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && (windows ? line[i + 1] === '"' : i + 1 < line.length)) word += line[++i];
      else word += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      inWord = true;
    } else if (c === '\\' && escapes(line[i + 1])) {
      word += line[++i];
      inWord = true;
    } else if (/\s/.test(c)) {
      if (inWord) argv.push(word);
      word = '';
      inWord = false;
    } else {
      word += c;
      inWord = true;
    }
  }
  if (quote) return { problem: 'A quote is not closed.' };
  if (inWord) argv.push(word);
  if (argv.length === 0) return { problem: 'Give the command that starts the server.' };
  if (argv.length > 64 || argv.some((a) => a.length > 1024)) return { problem: 'That command is too long.' };
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  if (argv.some((a) => /[\u0000-\u001f\u007f]/.test(a))) return { problem: 'The command cannot contain control characters.' };
  return { argv };
}

const MASK = '•••';
/**
 * Flags npx and uvx take with no value, and that no other program is likely to read as one that
 * takes a value (`-i` is a key file for ssh). Any other flag may carry one, so it is masked.
 */
const BARE_FLAGS = new Set(['-y', '--yes', '-q', '--quiet', '--silent']);

/**
 * The command as devices may see it. Looking for the shapes of a secret always misses some, so
 * the rule is the other way round: only the program, the known bare flags right after it, and
 * the word after those (the server's package or script) are shown; every other argument is
 * masked, flags included. The real command is sealed.
 */
export function maskCommand(argv: string[]): { shown: string[]; secrets: string[] } {
  const secrets: string[] = [];
  const hide = (value: string): string => {
    if (value.length >= 4) secrets.push(value);
    return MASK;
  };
  // The program, then its leading bare flags, then one name; everything after is masked.
  let stage: 'flags' | 'rest' = 'flags';
  const shown = argv.map((arg, index) => {
    // A program's path may hold spaces and brackets, as in C:\Program Files (x86).
    if (index === 0) return /^[A-Za-z0-9@._/\\:+ ()-]+$/.test(arg) ? arg : hide(arg);
    if (stage === 'flags' && BARE_FLAGS.has(arg)) return arg;
    if (stage === 'flags') {
      stage = 'rest';
      if (!arg.startsWith('-') && /^[@A-Za-z0-9._/-]{1,120}$/.test(arg)) return arg;
    }
    return hide(arg);
  });
  return { shown, secrets };
}

/** Removes the given secrets, as written and as a URL would carry them, from text a server printed. */
export function withoutSecrets(text: string, secrets: string[]): string {
  const forms = new Set<string>();
  for (const secret of secrets) {
    forms.add(secret);
    forms.add(encodeURIComponent(secret));
    try {
      forms.add(decodeURIComponent(secret));
    } catch {
      // Not encoded.
    }
    // Each part of an address, such as its password, on its own too.
    for (const part of secret.split(/[:@/?&=]+/)) if (part.length >= 6) forms.add(part);
  }
  return [...forms].filter((f) => f.length >= 4).sort((a, b) => b.length - a.length).reduce((out, form) => out.replaceAll(form, MASK), text);
}

/** The command as one line again, quoted where needed, for showing it. */
export function joinCommand(argv: string[]): string {
  return argv.map((a) => (/^[A-Za-z0-9@%+=:,./_-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`)).join(' ');
}

/**
 * The name an engine knows a server by, from its label: short, plain, and never `warsha`,
 * which is the node's own. `taken` holds the names already used in this turn.
 */
export function engineName(label: string, taken: Set<string>): string {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'tools';
  let name = base === 'warsha' ? 'warsha_2' : base;
  for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
  taken.add(name);
  return name;
}

export interface ProbeResult {
  ok: boolean;
  detail: string;
  tools: string[];
}

/** A server's own words, made safe to show. */
const said = (value: unknown, fallback: string): string => (typeof value === 'string' && value !== '' ? value : value === undefined || value === null ? fallback : JSON.stringify(value)).slice(0, 200);

const toolNames = (result: unknown): string[] =>
  ((result as { tools?: { name?: unknown }[] } | null)?.tools ?? [])
    .map((t) => (typeof t.name === 'string' ? t.name.slice(0, 128) : null))
    .filter((n): n is string => n !== null)
    .slice(0, 100);

const describeTools = (tools: string[]): string =>
  tools.length === 0 ? 'Works, but offers no tools.' : `Works · ${tools.length === 1 ? '1 tool' : `${tools.length} tools`}: ${tools.slice(0, 8).join(', ')}${tools.length > 8 ? ', …' : ''}`;

const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'warsha', version: '0.0.0' } } };

/**
 * Starts a local server, asks it for its tools over stdin and stdout, and stops it. With a
 * sandbox it runs confined, as it will for an agent; without one it still gets an
 * environment without keys.
 */
export function probeLocal(argv: string[], options: { cwd: string; sandbox: { policy: SandboxPolicy; bwrap: string } | null }): Promise<ProbeResult> {
  const [command = '', ...args] = argv;
  const run = options.sandbox ? confine(command, args, options.cwd, options.sandbox.policy, options.sandbox.bwrap) : { command, args };
  return new Promise((resolve) => {
    let settled = false;
    let out = '';
    let err = '';
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(run.command, run.args, { cwd: options.cwd, env: confinedEnv(process.env), stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    } catch (error) {
      resolve({ ok: false, detail: `It could not start: ${error instanceof Error ? error.message : String(error)}`, tools: [] });
      return;
    }
    const finish = (result: ProbeResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (child.pid && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        // Already gone.
      }
      resolve(result);
    };
    const lastError = (): string => err.trim().split('\n').slice(-2).join(' ').slice(0, 200);
    const timer = setTimeout(() => finish({ ok: false, detail: `It did not answer in ${LOCAL_TIMEOUT_MS / 1000} seconds.${lastError() ? ` It said: ${lastError()}` : ''}`, tools: [] }), LOCAL_TIMEOUT_MS);
    const send = (message: unknown): void => {
      child.stdin?.write(`${JSON.stringify(message)}\n`);
    };
    child.on('error', (error) => finish({ ok: false, detail: `It could not start: ${error.message}`, tools: [] }));
    child.on('exit', (code) => finish({ ok: false, detail: `It stopped (exit code ${code ?? 'none'}) before listing its tools.${lastError() ? ` It said: ${lastError()}` : ''}`, tools: [] }));
    child.stdin?.on('error', () => undefined);
    child.stderr?.on('data', (chunk: Buffer) => {
      err = (err + chunk.toString('utf8')).slice(-4000);
    });
    child.stdout?.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
      if (out.length > MAX_OUTPUT) return finish({ ok: false, detail: 'It sent more than Warsha reads.', tools: [] });
      let newline: number;
      while ((newline = out.indexOf('\n')) >= 0) {
        const line = out.slice(0, newline).trim();
        out = out.slice(newline + 1);
        if (!line) continue;
        let message: { id?: unknown; result?: unknown; error?: { message?: unknown } };
        try {
          message = JSON.parse(line) as typeof message;
        } catch {
          continue;
        }
        if (message.error && (message.id === 1 || message.id === 2)) {
          return finish({ ok: false, detail: `It refused: ${said(message.error.message, 'no reason given')}`, tools: [] });
        }
        if (message.id === 1) {
          send({ jsonrpc: '2.0', method: 'notifications/initialized' });
          send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
        } else if (message.id === 2) {
          const tools = toolNames(message.result);
          return finish({ ok: true, detail: describeTools(tools), tools });
        }
      }
    });
    send(initialize);
  });
}

/** Reads one JSON-RPC answer from a response that is plain JSON or a stream of events. */
async function answerOf(response: Response, id: number): Promise<{ result?: unknown; error?: { message?: unknown } } | null> {
  const text = (await response.text()).slice(0, MAX_OUTPUT);
  const type = response.headers.get('content-type') ?? '';
  const candidates = type.includes('text/event-stream')
    ? text
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
    : [text];
  for (const candidate of candidates) {
    try {
      const message = JSON.parse(candidate) as { id?: unknown; result?: unknown; error?: { message?: unknown } };
      if (message.id === id) return message;
    } catch {
      // Not JSON: passed over.
    }
  }
  return null;
}

/** The headers a call to a remote server carries. The key, when there is one, goes only here. */
function remoteHeaders(key: string | null, session: string | null): Record<string, string> {
  return {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': PROTOCOL,
    ...(key ? { authorization: `Bearer ${key}` } : {}),
    ...(session ? { 'mcp-session-id': session } : {}),
  };
}

/** Calls a remote server and lists its tools. Redirects are not followed, so the key goes nowhere else. */
export async function probeRemote(url: string, key: string | null): Promise<ProbeResult> {
  const post = (body: unknown, session: string | null): Promise<Response> =>
    fetch(url, { method: 'POST', headers: remoteHeaders(key, session), body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS) });
  const hide = (text: string): string => (key ? text.replaceAll(key, '[key removed]') : text);
  try {
    const first = await post(initialize, null);
    if (first.status >= 300 && first.status < 400) return { ok: false, detail: `It answered with a redirect (${first.status}), which Warsha does not follow, so a key is never sent elsewhere.`, tools: [] };
    if (first.status === 401 || first.status === 403) return { ok: false, detail: `It refused the key (${first.status}).`, tools: [] };
    if (!first.ok) return { ok: false, detail: `It answered ${first.status}.`, tools: [] };
    const session = first.headers.get('mcp-session-id');
    const hello = await answerOf(first, 1);
    if (!hello) return { ok: false, detail: 'It answered, but not as a tool server (MCP).', tools: [] };
    if (hello.error) return { ok: false, detail: hide(`It refused: ${said(hello.error.message, 'no reason given')}`), tools: [] };
    await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, session).then((r) => r.body?.cancel());
    const listed = await answerOf(await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, session), 2);
    if (!listed || listed.error) return { ok: false, detail: hide(`It did not list its tools${listed?.error ? `: ${said(listed.error.message, 'no reason given')}` : '.'}`), tools: [] };
    const tools = toolNames(listed.result);
    return { ok: true, detail: describeTools(tools), tools };
  } catch (error) {
    const reason = error instanceof Error ? (error.name === 'TimeoutError' ? `it did not answer in ${REMOTE_TIMEOUT_MS / 1000} seconds` : error.message) : String(error);
    return { ok: false, detail: hide(`It could not be reached: ${reason}.`), tools: [] };
  }
}

/** Request headers passed through to a remote server. Everything else, the agent's token included, stays here. */
const PASS_REQUEST = ['content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id'];
const PASS_RESPONSE = ['content-type', 'mcp-session-id', 'cache-control'];

/**
 * Passes one MCP request from an agent to a remote server and streams the answer back. The
 * address is the saved one, never the agent's choice; the key is added here and redirects are
 * refused, so it cannot be sent anywhere else.
 */
export async function forwardToRemote(request: IncomingMessage, response: ServerResponse, url: string, key: string | null): Promise<void> {
  const method = request.method ?? 'GET';
  if (!['GET', 'POST', 'DELETE'].includes(method)) {
    response.writeHead(405).end();
    return;
  }
  let body: Buffer | undefined;
  if (method === 'POST') {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_REQUEST) {
        response.writeHead(413).end();
        return;
      }
      chunks.push(chunk);
    }
    body = Buffer.concat(chunks);
  }
  const headers: Record<string, string> = {};
  for (const name of PASS_REQUEST) {
    const value = request.headers[name];
    if (typeof value === 'string') headers[name] = value;
  }
  if (key) headers.authorization = `Bearer ${key}`;
  const abort = new AbortController();
  response.on('close', () => abort.abort());
  let upstream: Response;
  try {
    upstream = await fetch(url, { method, headers, body: body ? new Uint8Array(body) : undefined, redirect: 'manual', signal: abort.signal });
  } catch {
    if (!response.headersSent) response.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'The tool server could not be reached.' }));
    return;
  }
  if (upstream.status >= 300 && upstream.status < 400) {
    await upstream.body?.cancel();
    response.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'The tool server answered with a redirect, which Warsha does not follow.' }));
    return;
  }
  const out: Record<string, string> = {};
  for (const name of PASS_RESPONSE) {
    const value = upstream.headers.get(name);
    if (value) out[name] = value;
  }
  response.writeHead(upstream.status, out);
  if (!upstream.body) {
    response.end();
    return;
  }
  Readable.fromWeb(upstream.body as unknown as NodeReadableStream)
    .on('error', () => response.destroy())
    .pipe(response);
}
