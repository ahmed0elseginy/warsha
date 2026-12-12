import { fromBase64Url } from '@warsha/client-runtime';
import { randomBytes } from 'node:crypto';
import { request as httpRequest, type IncomingHttpHeaders, type OutgoingHttpHeaders } from 'node:http';
import type { Readable } from 'node:stream';
import { cookieOf, forwardHeaders, same, type OpenPort } from './ports.js';

const SESSION_MS = 12 * 60 * 60 * 1000;
const EXCHANGE_MS = 2 * 60 * 1000;
const LINK_KEY = 'warsha_preview';
const SHARE_KEY = 'warsha_share';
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
  token: string;
  until: number;
  opens: number;
}

interface Preview {
  /** Hex, part of the preview's address. */
  id: string;
  target: number;
  sessions: Map<string, { clientId: string | null; shareId: string | null; until: number }>;
  exchanges: Map<string, { clientId: string; until: number }>;
  shares: Map<string, Share>;
}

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

  constructor(private readonly now: () => number = Date.now) {}

  private address(preview: Preview, relayUrl: string, route: string): URL {
    const base = new URL(relayUrl);
    base.hostname = `p${hex(fromBase64Url(route))}${preview.id}.${base.hostname}`;
    base.pathname = '/';
    return base;
  }

  private entry(target: OpenPort): Preview {
    if (target.blocked) throw new Error('That port is never forwarded.');
    let preview = this.previews.get(target.port);
    if (!preview) {
      preview = { id: randomBytes(8).toString('hex'), target: target.port, sessions: new Map(), exchanges: new Map(), shares: new Map() };
      this.previews.set(target.port, preview);
    }
    return preview;
  }

  /** A link that opens `target` once, for the paired device `clientId`. */
  open(target: OpenPort, clientId: string, relayUrl: string, route: string): { url: string; expiresAt: string } {
    const preview = this.entry(target);
    const key = randomBytes(24).toString('base64url');
    preview.exchanges.set(key, { clientId, until: this.now() + EXCHANGE_MS });
    const url = this.address(preview, relayUrl, route);
    url.searchParams.set(LINK_KEY, key);
    return { url: url.toString(), expiresAt: new Date(this.now() + SESSION_MS).toISOString() };
  }

  /** A link anyone holding it can open until it expires or is revoked. */
  share(target: OpenPort, minutes: number, relayUrl: string, route: string): { id: string; url: string; expiresAt: string } {
    const preview = this.entry(target);
    const share: Share = { id: randomBytes(8).toString('hex'), token: randomBytes(24).toString('base64url'), until: this.now() + minutes * 60_000, opens: 0 };
    preview.shares.set(share.id, share);
    const url = this.address(preview, relayUrl, route);
    url.searchParams.set(SHARE_KEY, share.token);
    return { id: share.id, url: url.toString(), expiresAt: new Date(share.until).toISOString() };
  }

  shares(relayUrl: string | null, route: string | null): Array<{ id: string; port: number; url: string | null; expiresAt: string; opens: number }> {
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

  revoke(clientId: string): void {
    for (const preview of this.previews.values()) {
      for (const [key, session] of preview.sessions) if (session.clientId === clientId) preview.sessions.delete(key);
      for (const [key, offer] of preview.exchanges) if (offer.clientId === clientId) preview.exchanges.delete(key);
    }
  }

  closeAll(): void {
    this.previews.clear();
  }

  /** Answers one request the relay passed on. */
  handle(request: RelayedRequest, reply: RelayedReply): void {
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
    const now = this.now();

    const admit = (clientId: string | null, shareId: string | null): void => {
      const session = randomBytes(24).toString('base64url');
      preview.sessions.set(session, { clientId, shareId, until: now + SESSION_MS });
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
      const offer = preview.exchanges.get(key);
      preview.exchanges.delete(key);
      if (offer && offer.until >= now) return admit(offer.clientId, null);
    }
    const token = url.searchParams.get(SHARE_KEY);
    if (token !== null) {
      const share = [...preview.shares.values()].find((s) => same(s.token, token));
      if (share && share.until >= now) {
        share.opens += 1;
        return admit(null, share.id);
      }
      return deny(410, 'This share link has expired or was revoked.');
    }

    const held = cookieOf(request, cookie);
    let admitted = false;
    if (held !== null) {
      for (const [stored, session] of preview.sessions) {
        if (!same(held, stored)) continue;
        const share = session.shareId ? [...preview.shares.values()].find((s) => s.id === session.shareId) : null;
        admitted = session.until >= now && (session.shareId === null || (share !== null && share !== undefined && share.until >= now));
        break;
      }
    }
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
