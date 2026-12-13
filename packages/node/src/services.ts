import type { ServiceTemplate } from '@warsha/contracts';

/**
 * Stage 11, plan 3.6: the broker. Agents reach outside services only through the node, which
 * adds the key. An agent never sees a key: not in its prompt, its environment or a response.
 *
 * Each service has a base address. A key is sealed for that address and is only ever sent
 * to it: the agent chooses a path under it, never a host.
 */

export interface Template {
  /** Fixed for known services; the owner gives it for any other API. */
  baseUrl: string | null;
  headers(key: string): Record<string, string>;
  /** A cheap call that only succeeds with a working key, and what it says on success. */
  probe: { method: 'GET' | 'POST'; path: string; body?: string; who(json: unknown): string | null };
}

export const TEMPLATES: Record<ServiceTemplate, Template> = {
  github: {
    baseUrl: 'https://api.github.com',
    headers: (key) => ({ authorization: `Bearer ${key}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' }),
    probe: { method: 'GET', path: '/user', who: (json) => str((json as { login?: unknown }).login) },
  },
  linear: {
    baseUrl: 'https://api.linear.app',
    // Linear takes a personal API key as the whole Authorization header.
    headers: (key) => ({ authorization: key, 'content-type': 'application/json' }),
    probe: {
      method: 'POST',
      path: '/graphql',
      body: JSON.stringify({ query: '{ viewer { name } }' }),
      who: (json) => str((json as { data?: { viewer?: { name?: unknown } } }).data?.viewer?.name),
    },
  },
  custom: {
    baseUrl: null,
    headers: (key) => ({ authorization: `Bearer ${key}` }),
    probe: { method: 'GET', path: '', who: () => null },
  },
};

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, 80) : null;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The base address in one form, or why it is refused: HTTPS only (plain HTTP to this computer
 * alone), no user or password in it, no query and no fragment.
 */
export function normalizeBaseUrl(template: ServiceTemplate, raw: string): { url: string } | { problem: string } {
  const fixed = TEMPLATES[template].baseUrl;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { problem: 'That is not a web address.' };
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) {
    return { problem: 'The address must start with https:// (plain http only to this computer).' };
  }
  if (url.username || url.password) return { problem: 'Put the key in the Key field, not in the address.' };
  if (url.search || url.hash) return { problem: 'The address cannot have a ? or # part. Put a key in the Key field.' };
  if (url.pathname.split('/').some((part) => part === '..' || part === '.')) return { problem: 'The address cannot contain . or .. parts.' };
  const clean = `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  if (fixed !== null && clean !== fixed) return { problem: `This service is reached at ${fixed}.` };
  return { url: clean };
}

/**
 * The full address for a path an agent gave, or why it is refused. The result is always under
 * the base address: the agent picks a path, never a host.
 */
export function resolvePath(baseUrl: string, path: string): { url: URL } | { problem: string } {
  // The URL parser drops tabs and newlines, so what the owner approves could differ from what is sent.
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  if (/[\u0000-\u0020\u007f-\u009f]/.test(path)) return { problem: 'The path cannot contain spaces or control characters. Encode them, such as %20.' };
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return { problem: 'The path must start with a single /, such as /user or /repos/owner/name/issues.' };
  const [pathname = ''] = path.split(/[?#]/);
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return { problem: 'The path is not correctly encoded.' };
  }
  if (decoded.split('/').some((part) => part === '..' || part === '.')) return { problem: 'The path cannot contain . or .. parts.' };
  const base = new URL(baseUrl);
  const url = new URL(`${baseUrl}${path}`);
  const prefix = base.pathname.replace(/\/+$/, '');
  if (url.origin !== base.origin || (prefix !== '' && url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`))) {
    return { problem: 'That path leads outside the service.' };
  }
  url.hash = '';
  return { url };
}

/** What a response may contain before it is cut, so one call cannot flood an agent's context. */
export const MAX_RESPONSE = 100_000;
const TIMEOUT_MS = 30_000;

export interface ServiceResponse {
  status: number;
  contentType: string;
  body: string;
  truncated: boolean;
}

/**
 * One call with the key added. Redirects are not followed, so a service cannot bounce the key
 * to another host; the key is cut out of anything that comes back.
 */
export async function sendRequest(
  template: ServiceTemplate,
  key: string,
  url: URL,
  method: string,
  body: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<ServiceResponse> {
  const headers: Record<string, string> = { 'user-agent': 'Warsha', ...TEMPLATES[template].headers(key) };
  if (body !== null && !headers['content-type']) headers['content-type'] = 'application/json';
  const response = await fetchImpl(url, { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
      if (size > MAX_RESPONSE) {
        truncated = true;
        await reader.cancel();
        break;
      }
    }
  }
  // Remove the key before cutting, so a key at the cut is not split past the check.
  let text = redactKey(Buffer.concat(chunks).toString('utf8'), key);
  if (text.length > MAX_RESPONSE) text = text.slice(0, MAX_RESPONSE);
  return { status: response.status, contentType: response.headers.get('content-type') ?? '', body: trimKeyPrefix(text, key), truncated };
}

/** The key in the forms a service might echo it: as is, escaped for JSON or a URL, or in base64. */
export function redactKey(text: string, key: string): string {
  const forms = new Set([key, JSON.stringify(key).slice(1, -1), encodeURIComponent(key), Buffer.from(key).toString('base64'), Buffer.from(key).toString('base64url')]);
  let out = text;
  for (const form of [...forms].sort((a, b) => b.length - a.length)) if (form.length >= 8) out = out.split(form).join('[key removed]');
  return out;
}

/** A body cut mid-key would end in its first characters; drop such an ending. */
function trimKeyPrefix(text: string, key: string): string {
  for (let n = Math.min(key.length - 1, text.length); n >= 4; n--) {
    if (text.endsWith(key.slice(0, n))) return `${text.slice(0, -n)}[key removed]`;
  }
  return text;
}

/** Calls the template's probe with a key and says, in a line, whether it works. */
export async function testKey(template: ServiceTemplate, baseUrl: string, key: string, fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; detail: string }> {
  const probe = TEMPLATES[template].probe;
  const target = probe.path === '' ? { url: new URL(baseUrl) } : resolvePath(baseUrl, probe.path);
  if ('problem' in target) return { ok: false, detail: target.problem };
  try {
    const response = await sendRequest(template, key, target.url, probe.method, probe.body ?? null, fetchImpl);
    if (response.status === 401 || response.status === 403) return { ok: false, detail: `The service refused the key (${response.status}).` };
    if (response.status >= 400) return { ok: false, detail: `The service answered ${response.status}.` };
    let who: string | null = null;
    try {
      who = probe.who(JSON.parse(response.body));
    } catch {
      who = null;
    }
    if (template !== 'custom' && who === null) return { ok: false, detail: 'The service answered, but not as expected. Check the key.' };
    return { ok: true, detail: who ? `Works · signed in as ${who}` : `Works · answered ${response.status}` };
  } catch (error) {
    const reason = error instanceof Error ? (error.name === 'TimeoutError' ? 'it did not answer in 30 seconds' : error.message) : String(error);
    return { ok: false, detail: `Could not reach the service: ${reason}.` };
  }
}

/** Methods that change nothing. An agent may use them without asking; the rest ask first. */
/** The most a body may hold, so the owner is always shown the whole of what is sent. */
export const MAX_BODY = 8000;
export const READ_METHODS = new Set(['GET', 'HEAD']);
export const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
