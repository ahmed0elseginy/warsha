import { fromBase64Url } from '@warsha/client-runtime';
import { createHash, randomBytes } from 'node:crypto';
import { request as httpRequest, type IncomingHttpHeaders, type OutgoingHttpHeaders } from 'node:http';
import type { Readable } from 'node:stream';
import { cookieOf, forwardHeaders, type OpenPort } from './ports.js';

const SESSION_MS = 12 * 60 * 60 * 1000;
const EXCHANGE_MS = 2 * 60 * 1000;
const LINK_KEY = 'warsha_preview';
const SHARE_KEY = 'warsha_share';
/** Browsers let in at once, per preview and per share link; the oldest make room. */
const MAX_SESSIONS = 256;
const MAX_SESSIONS_PER_SHARE = 64;
const MAX_EXCHANGES = 64;
/** How long a port's check that it is still a project's dev server holds. */
const CHECK_MS = 5_000;
/** How long a share link may live, in minutes. */
export const SHARE_MINUTES = [15, 60, 240, 1440] as const;

/** A request the relay passed on, as it arrived there. */
export interface RelayedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: Readable;
}

export interface RelayedReply {
  head(status: number, headers: OutgoingHttpHeaders): void;
  body: NodeJS.WritableStream;
}

interface Share {
  id: string;
  /** The link's secret, kept only as its hash. */
  tokenHash: string;
  /** Shown again in the list, so the owner can copy it. */
  token: string;
  /** The device that made it: revoking that device ends it too. */
  by: string;
  until: number;
  opens: number;
}

interface Preview {
  /** Hex, part of the preview's address. */
  id: string;
  target: number;
  /** By the hash of the browser's cookie, so a lookup compares no secrets. */
  sessions: Map<string, { clientId: string | null; shareId: string | null; until: number }>;
  exchanges: Map<string, { clientId: string; until: number }>;
  shares: Map<string, Share>;
  /** When the port was last found to be a project's dev server, and not a blocked one. */
  checkedAt: number;
}

const digest = (secret: string): string => createHash('sha256').update(secret).digest('base64url');

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

/**
 * Dev servers seen from anywhere, through the relay. Each forwarded port gets an address
 * of its own under the relay's domain, `p<route><id>.<relay>`, so the previewed site is an
 * origin apart from the app. The relay can read these pages: the owner chose that, since
 * share links for people without a paired device need it anyway. A browser gets in with a
 * one-time link made for a paired device, or a share link the owner made, which expires,
 * counts its opens and can be revoked. Either is traded for a cookie of its own.
 */
export class RelayPreviews {
  private readonly previews = new Map<number, Preview>();

  /**
   * @param allowed Whether a port is still one of the projects' dev servers and not a
   *   blocked one, asked again every few seconds while a preview is used: the port may
   *   have been taken over by something else since the link was made.
   */
  constructor(
    private readonly allowed: (port: number) => Promise<boolean> = () => Promise.resolve(true),
    private readonly now: () => number = Date.now,
  ) {}

  /** Drops what has expired, and a preview with nothing left. */
  private prune(): void {
    const now = this.now();
    for (const [port, preview] of this.previews) {
      for (const [key, session] of preview.sessions) if (session.until < now) preview.sessions.delete(key);
      for (const [key, offer] of preview.exchanges) if (offer.until < now) preview.exchanges.delete(key);
      for (const [id, share] of preview.shares) if (share.until < now) preview.shares.delete(id);
      if (!preview.sessions.size && !preview.exchanges.size && !preview.shares.size) this.previews.delete(port);
    }
  }

  private address(preview: Preview, relayUrl: string, route: string): URL {
    const base = new URL(relayUrl);
    base.hostname = `p${hex(fromBase64Url(route))}${preview.id}.${base.hostname}`;
    base.pathname = '/';
    return base;
  }

  private entry(target: OpenPort): Preview {
    if (target.blocked) throw new Error('That port is never forwarded.');
    this.prune();
    let preview = this.previews.get(target.port);
    if (!preview) {
      preview = { id: randomBytes(8).toString('hex'), target: target.port, sessions: new Map(), exchanges: new Map(), shares: new Map(), checkedAt: this.now() };
      this.previews.set(target.port, preview);
    }
    return preview;
  }

  /** A link that opens `target` once, for the paired device `clientId`. */
  open(target: OpenPort, clientId: string, relayUrl: string, route: string): { url: string; expiresAt: string } {
    const preview = this.entry(target);
    const key = randomBytes(24).toString('base64url');
    if (preview.exchanges.size >= MAX_EXCHANGES) preview.exchanges.delete(preview.exchanges.keys().next().value!);
    preview.exchanges.set(digest(key), { clientId, until: this.now() + EXCHANGE_MS });
    const url = this.address(preview, relayUrl, route);
    url.searchParams.set(LINK_KEY, key);
    return { url: url.toString(), expiresAt: new Date(this.now() + SESSION_MS).toISOString() };
  }

  /** A link anyone holding it can open until it expires or is revoked. */
  share(target: OpenPort, minutes: number, relayUrl: string, route: string, by: string): { id: string; url: string; expiresAt: string } {
    const preview = this.entry(target);
    const token = randomBytes(24).toString('base64url');
    const share: Share = { id: randomBytes(8).toString('hex'), token, tokenHash: digest(token), by, until: this.now() + minutes * 60_000, opens: 0 };
    preview.shares.set(share.id, share);
    const url = this.address(preview, relayUrl, route);
    url.searchParams.set(SHARE_KEY, share.token);
    return { id: share.id, url: url.toString(), expiresAt: new Date(share.until).toISOString() };
  }

  shares(relayUrl: string | null, route: string | null): Array<{ id: string; port: number; url: string | null; expiresAt: string; opens: number }> {
    this.prune();
    const list = [];
    for (const preview of this.previews.values()) {
      for (const share of preview.shares.values()) {
        if (share.until < this.now()) continue;
        let url: string | null = null;
        if (relayUrl && route) {
          const address = this.address(preview, relayUrl, route);
          address.searchParams.set(SHARE_KEY, share.token);
          url = address.toString();
        }
        list.push({ id: share.id, port: preview.target, url, expiresAt: new Date(share.until).toISOString(), opens: share.opens });
      }
    }
    return list;
  }

  /** Ends a share link, and every browser that came in through it. */
  revokeShare(id: string): boolean {
    for (const preview of this.previews.values()) {
      if (!preview.shares.delete(id)) continue;
      for (const [key, session] of preview.sessions) if (session.shareId === id) preview.sessions.delete(key);
      return true;
    }
    return false;
  }

  /** Ends what a device opened, and the share links it made with everyone they let in. */
  revoke(clientId: string): void {
    for (const preview of this.previews.values()) {
      for (const share of [...preview.shares.values()]) if (share.by === clientId) this.revokeShare(share.id);
      for (const [key, session] of preview.sessions) if (session.clientId === clientId) preview.sessions.delete(key);
      for (const [key, offer] of preview.exchanges) if (offer.clientId === clientId) preview.exchanges.delete(key);
    }
  }

  /** Stop on a port ends its relay preview too: every browser, link and share link. */
  closePort(port: number): void {
    this.previews.delete(port);
  }

  closeAll(): void {
    this.previews.clear();
  }

  /** Answers one request the relay passed on. */
  handle(request: RelayedRequest, reply: RelayedReply): void {
    void this.answer(request, reply).catch(() => {
      try {
        reply.head(502, { 'content-type': 'text/plain; charset=utf-8' });
        reply.body.end();
      } catch {
        // The answer had already begun.
      }
    });
  }

  private async answer(request: RelayedRequest, reply: RelayedReply): Promise<void> {
    const deny = (status: number, text: string) => {
      reply.head(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      reply.body.end(`${text}\n`);
      request.body.resume();
    };
    const id = /^p[0-9a-f]{32}([0-9a-f]{16})\./.exec(String(request.headers.host ?? ''))?.[1];
    const preview = id ? [...this.previews.values()].find((p) => p.id === id) : undefined;
    if (!preview) return deny(404, 'There is no such preview, or it was closed.');
    const cookie = `__warsha_${preview.id}`;
    const url = new URL(request.url, 'https://preview.invalid');
    // The port may have been closed and taken by something else since the link was made.
    if (this.now() - preview.checkedAt > CHECK_MS) {
      const allowed = await this.allowed(preview.target);
      // Stop, leaving the relay or the port's end may have come while asking.
      if (this.previews.get(preview.target) !== preview) return deny(404, 'There is no such preview, or it was closed.');
      if (!allowed) {
        this.previews.delete(preview.target);
        return deny(410, `Port ${preview.target} is no longer one of your projects' dev servers. Open it again from Warsha.`);
      }
      preview.checkedAt = this.now();
    }
    // Read after the wait, and every check below runs with no wait between it and the answer.
    const now = this.now();

    const admit = (clientId: string | null, shareId: string | null): void => {
      const session = randomBytes(24).toString('base64url');
      for (const [stored, held] of preview.sessions) if (held.until < now) preview.sessions.delete(stored);
      // Past the cap the oldest browser makes room: a shared link cannot grow this without end.
      const ofShare = shareId ? [...preview.sessions].filter(([, held]) => held.shareId === shareId) : [];
      if (ofShare.length >= MAX_SESSIONS_PER_SHARE) preview.sessions.delete(ofShare[0]![0]);
      if (preview.sessions.size >= MAX_SESSIONS) preview.sessions.delete(preview.sessions.keys().next().value!);
      preview.sessions.set(digest(session), { clientId, shareId, until: now + SESSION_MS });
      url.searchParams.delete(LINK_KEY);
      url.searchParams.delete(SHARE_KEY);
      reply.head(303, {
        'set-cookie': `${cookie}=${session}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.floor(SESSION_MS / 1000)}`,
        location: `${url.pathname}${url.search}`,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      });
      reply.body.end();
      request.body.resume();
    };

    const key = url.searchParams.get(LINK_KEY);
    if (key !== null) {
      const offer = preview.exchanges.get(digest(key));
      preview.exchanges.delete(digest(key));
      if (offer && offer.until >= now) return admit(offer.clientId, null);
    }
    const token = url.searchParams.get(SHARE_KEY);
    if (token !== null) {
      const hashed = digest(token);
      const share = [...preview.shares.values()].find((s) => s.tokenHash === hashed);
      if (share && share.until >= now) {
        share.opens += 1;
        return admit(null, share.id);
      }
      return deny(410, 'This share link has expired or was revoked.');
    }

    const held = cookieOf(request, cookie);
    const session = held === null ? undefined : preview.sessions.get(digest(held));
    const share = session?.shareId ? preview.shares.get(session.shareId) : undefined;
    const admitted = session !== undefined && session.until >= now && (session.shareId === null || (share !== undefined && share.until >= now));
    if (!admitted) return deny(403, 'This preview is not open for this browser. Open it again from Warsha, or ask for a new share link.');


    const upstream = httpRequest(
      { host: '127.0.0.1', port: preview.target, method: request.method, path: request.url, headers: forwardHeaders(request, preview.target) },
      (response) => {
        const headers: OutgoingHttpHeaders = { ...response.headers };
        delete headers['x-frame-options'];
        const policy = headers['content-security-policy'];
        if (typeof policy === 'string') headers['content-security-policy'] = policy.replace(/frame-ancestors[^;]*;?/i, '');
        // A cookie for the relay's whole domain would reach the other previews and the app.
        const set = headers['set-cookie'];
        if (Array.isArray(set)) headers['set-cookie'] = set.map((c) => c.replace(/;\s*domain=[^;]*/gi, ''));
        const location = headers.location;
        if (typeof location === 'string') headers.location = location.replace(new RegExp(`^https?://(localhost|127\\.0\\.0\\.1):${preview.target}`), '');
        reply.head(response.statusCode ?? 502, headers);
        response.pipe(reply.body);
      },
    );
    upstream.on('error', () => deny(502, `Nothing answers on port ${preview.target} any more.`));
    request.body.pipe(upstream);
  }
}
