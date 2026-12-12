#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { startRelay } from './relay.js';

const USAGE = `warsha-relay: passes encrypted traffic between your devices and your Warsha computers.

  warsha-relay --secret-file FILE [--port 8443] [--host 0.0.0.0] [--cert FILE --key FILE] [--web-dir DIR]

  --secret-file  A file holding the secret your computers give to use this relay.
                 Make one with: node -e "console.log(crypto.randomBytes(32).toString('base64url'))" > relay-secret
  --cert, --key  Serve HTTPS directly. Without them it speaks plain HTTP, for a proxy
                 in front that holds the certificate (Caddy, nginx).
  --web-dir      The built web app to serve. Defaults to the one in this repository.
  --behind-proxy Take each client's address from the X-Forwarded-For header, for the
                 per-address limit. Only from a proxy on this same machine.
`;

const { values } = parseArgs({
  options: {
    'secret-file': { type: 'string' },
    port: { type: 'string', default: '8443' },
    host: { type: 'string', default: '0.0.0.0' },
    cert: { type: 'string' },
    key: { type: 'string' },
    'web-dir': { type: 'string' },
    'behind-proxy': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});

if (values.help || !values['secret-file']) {
  process.stdout.write(USAGE);
  process.exit(values.help ? 0 : 1);
}
const secret = readFileSync(values['secret-file'], 'utf8').trim();
if (secret.length < 16) {
  process.stderr.write('The secret is too short. Use at least 16 characters.\n');
  process.exit(1);
}
if (Boolean(values.cert) !== Boolean(values.key)) {
  process.stderr.write('Give both --cert and --key, or neither.\n');
  process.exit(1);
}
const relay = await startRelay({
  port: Number(values.port),
  host: values.host,
  secret,
  webDir: values['web-dir'],
  behindProxy: values['behind-proxy'],
  tls: values.cert && values.key ? { cert: readFileSync(values.cert, 'utf8'), key: readFileSync(values.key, 'utf8') } : undefined,
  log: (line) => process.stdout.write(`${line}\n`),
});
const stop = () => void relay.close().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
