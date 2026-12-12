import { randomBytes } from 'node:crypto';
import { closeSync, constants, createReadStream, fstatSync, openSync, readdirSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, relative, sep } from 'node:path';

export const PREVIEW_PREFIX = '/preview/';
const LIFETIME_MS = 60 * 60 * 1000;
const SKIP = new Set(['node_modules', '.git']);

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

/**
 * The page runs as an origin of its own (a sandbox without same-origin), so it can never
 * read the app's storage or act as the app. It may load only its own folder and may not
 * reach any other address. It may be framed by the app and by nothing else.
 */
const POLICY = [
  'sandbox allow-scripts allow-forms allow-modals',
  "default-src 'self' data: blob:",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'self'",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join('; ');

interface Grant {
  root: string;
  expires: number;
  /** The device that asked for it. The link dies with that device's access. */
  clientId: string;
}

/** Whether a file inside the root is one a preview may show: no dotfile, no .git, no node_modules. */
function shown(root: string, file: string): boolean {
  if (file !== root && !file.startsWith(root + sep)) return false;
  return relative(root, file)
    .split(/[\\/]/)
    .every((part) => part === '' || (!part.startsWith('.') && !SKIP.has(part)));
}

/** The real path of an opened file, so what is checked is what is read. */
function openedPath(fd: number, guess: string): string | null {
  if (process.platform === 'linux') return readlinkSync(`/proc/self/fd/${fd}`);
  // Elsewhere the path is resolved again and must still be the very file that was opened.
  const again = realpathSync(guess);
  const a = fstatSync(fd);
  const b = statSync(again);
  return a.dev === b.dev && a.ino === b.ino ? again : null;
}

/** Short-lived links that each open one task folder, read-only. */
export class Previews {
  private readonly grants = new Map<string, Grant>();

  constructor(private readonly now: () => number = Date.now) {}

  /** A link for a folder, good for an hour. The token is the only key to it. */
  open(folder: string, clientId: string): { path: string; expiresAt: string } {
    this.prune();
    const token = randomBytes(24).toString('base64url');
    const expires = this.now() + LIFETIME_MS;
    this.grants.set(token, { root: realpathSync(folder), expires, clientId });
    return { path: `${PREVIEW_PREFIX}${token}/`, expiresAt: new Date(expires).toISOString() };
  }

  /** The HTML pages in a folder, the likely front page first. */
  static pages(folder: string, limit = 50): string[] {
    const found: string[] = [];
    const walk = (dir: string, depth: number): void => {
      if (depth > 4 || found.length >= limit) return;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full, depth + 1);
        else if (entry.isFile() && /\.html?$/i.test(entry.name)) found.push(relative(folder, full).split(sep).join('/'));
        if (found.length >= limit) return;
      }
    };
    walk(folder, 0);
    const rank = (page: string): number => (page === 'index.html' ? 0 : page.endsWith('/index.html') ? 1 + page.split('/').length : 10);
    return found.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  }

  /** Serves a request under the preview prefix. */
  serve(request: IncomingMessage, response: ServerResponse): void {
    const headers = {
      'content-security-policy': POLICY,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cross-origin-resource-policy': 'same-origin',
      'cache-control': 'no-store',
    };
    const plain = (status: number, text: string): void => {
      response.writeHead(status, { ...headers, 'content-type': 'text/plain; charset=utf-8' }).end(`${text}\n`);
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405, 'Method not allowed');
    let rest: string;
    try {
      rest = decodeURIComponent((request.url ?? '').split('?')[0]?.slice(PREVIEW_PREFIX.length) ?? '');
    } catch {
      return plain(400, 'Bad request');
    }
    const slash = rest.indexOf('/');
    const token = slash === -1 ? rest : rest.slice(0, slash);
    const grant = this.grants.get(token);
    if (!grant || grant.expires < this.now()) {
      this.grants.delete(token);
      return plain(404, 'This preview link has expired. Open the preview again from the app.');
    }
    const inner = slash === -1 ? '' : rest.slice(slash + 1);
    if (inner.includes('\0') || !shown(grant.root, join(grant.root, inner))) return plain(404, 'Not found');
    // The file is opened once, and the checks run on what was opened, so a link swapped in
    // between cannot lead out of the folder or to a hidden file.
    let fd: number;
    let file: string;
    try {
      let target = realpathSync(join(grant.root, inner));
      if (statSync(target).isDirectory()) target = realpathSync(join(target, 'index.html'));
      fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW);
      const opened = openedPath(fd, target);
      if (opened === null || !fstatSync(fd).isFile()) {
        closeSync(fd);
        return plain(404, 'Not found');
      }
      file = opened;
    } catch {
      return plain(404, 'Not found');
    }
    // Only what a page is made of: a link into anything else, or a hidden file, shows nothing.
    const type = TYPES[extname(file).toLowerCase()];
    if (!shown(grant.root, file) || type === undefined) {
      closeSync(fd);
      return plain(404, 'Not found');
    }
    response.writeHead(200, { ...headers, 'content-type': type, 'content-length': String(fstatSync(fd).size) });
    if (request.method === 'HEAD') {
      closeSync(fd);
      response.end();
      return;
    }
    createReadStream('', { fd, autoClose: true })
      .on('error', () => response.destroy())
      .pipe(response);
  }

  /** Ends every link a device opened, when its access is revoked. */
  revoke(clientId: string): void {
    for (const [token, grant] of this.grants) if (grant.clientId === clientId) this.grants.delete(token);
  }

  private prune(): void {
    const now = this.now();
    for (const [token, grant] of this.grants) if (grant.expires < now) this.grants.delete(token);
  }
}
