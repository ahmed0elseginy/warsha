import { createReadStream, existsSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Where the built web app lives when the node runs from this repository. */
export const DEFAULT_WEB_DIR = fileURLToPath(new URL('../../web/dist', import.meta.url));

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

/**
 * Serves the web app's files. They are the same for everyone and hold no data: everything
 * a person sees comes over the WebSocket, after pairing. The page may load nothing from
 * any other address and may connect only back to this node.
 */
export function serveWebFile(webDir: string, request: IncomingMessage, response: ServerResponse, host: string, secure = false): void {
  const headers: Record<string, string> = {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-opener-policy': 'same-origin',
    'content-security-policy': [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "font-src 'self'",
      "img-src 'self' data:",
      `connect-src 'self' ${secure ? 'wss' : 'ws'}://${host}`,
      // Task previews, which are served from this node with a policy of their own.
      // and dev servers on this computer: directly here, through their forwards on the network.
      secure ? `frame-src 'self' https://${host.replace(/:\d+$/, '')}:*` : "frame-src 'self' http://localhost:* http://127.0.0.1:*",
      // Installing the app, and the service worker that shows push notifications.
      "manifest-src 'self'",
      "worker-src 'self'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join('; '),
  };
  const plain = (status: number, text: string): void => {
    response.writeHead(status, { ...headers, 'content-type': 'text/plain; charset=utf-8' }).end(`${text}\n`);
  };
  if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405, 'Method not allowed');

  let path: string;
  try {
    path = decodeURIComponent((request.url ?? '/').split('?')[0] ?? '/');
  } catch {
    return plain(400, 'Bad request');
  }
  if (path === '/') path = '/index.html';
  const file = normalize(join(webDir, path));
  if (!file.startsWith(webDir + sep) || path.includes('\0')) return plain(404, 'Not found');
  if (!existsSync(join(webDir, 'index.html'))) {
    return plain(404, 'The web app has not been built. Run "npm run build" in the Warsha folder, then reload.');
  }
  if (!existsSync(file) || !statSync(file).isFile()) return plain(404, 'Not found');

  const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
  // Built assets carry a hash in their name and never change; the page itself is always fresh.
  const cache = path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
  response.writeHead(200, { ...headers, 'content-type': type, 'cache-control': cache, 'content-length': String(statSync(file).size) });
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  createReadStream(file)
    .on('error', () => response.destroy())
    .pipe(response);
}
