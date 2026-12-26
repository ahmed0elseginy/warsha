import 'reflect-metadata';
import { createHash, webcrypto } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import * as x509 from '@peculiar/x509';

x509.cryptoProvider.set(webcrypto as never);

type CryptoKey = webcrypto.CryptoKey;

const KEY_ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SIGNING = { name: 'ECDSA', hash: 'SHA-256' } as const;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Apple refuses server certificates that last longer than this. */
const SERVER_DAYS = 397;
const CA_YEARS = 10;
/** A server certificate this close to its end is made again at the next start. */
const RENEW_DAYS = 30;

/**
 * The private networks the node's own authority may vouch for, and nothing else. A copy of
 * its key could not be used to pose as any site on the internet: every browser that honours
 * name constraints refuses a certificate from it for a public name or address.
 */
const PERMITTED: Array<[number, number, number, number, number]> = [
  [10, 0, 0, 0, 8],
  [172, 16, 0, 0, 12],
  [192, 168, 0, 0, 16],
  [127, 0, 0, 0, 8],
  [169, 254, 0, 0, 16],
];

export interface NodeTls {
  /** The authority a phone installs once, as PEM and DER. */
  caPem: string;
  caDer: Buffer;
  /** SHA-256 of the authority, as colon-separated hex, the way phones show it. */
  caFingerprint: string;
  caName: string;
  /** For the HTTPS server. */
  key: string;
  cert: string;
  addresses: string[];
}

/** Adapters that software makes (WSL, Hyper-V, Docker, virtual machines, VPNs): a phone cannot reach those. */
const VIRTUAL_ADAPTER = /^(vethernet|veth|docker|br-|virbr|vmnet|vboxnet|utun|tun|tap|tailscale|zt|wg)|wsl|hyper-v|virtualbox|vmware|loopback/i;

/**
 * Private IPv4 addresses of this machine that a phone on the same network could reach, the
 * likely one first: the code a phone scans carries the first, and with WSL or Docker
 * installed the address of a virtual adapter used to come before the Wi-Fi's.
 */
export function lanAddresses(interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces()): string[] {
  const real = new Set<string>();
  const virtual = new Set<string>();
  for (const [name, list] of Object.entries(interfaces)) {
    for (const entry of list ?? []) {
      if (entry.family === 'IPv4' && !entry.internal && isPrivateIpv4(entry.address)) (VIRTUAL_ADAPTER.test(name) ? virtual : real).add(entry.address);
    }
  }
  return [...[...real].sort(), ...[...virtual].filter((address) => !real.has(address)).sort()];
}

export function isPrivateIpv4(address: string): boolean {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return false;
  return PERMITTED.some(([a, b, c, d, bits]) => {
    const base = ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
    const value = ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (value & mask) === (base & mask);
  });
}

// ---- A little DER, for the one extension the library does not build ------------------

function tlv(tag: number, body: Uint8Array): Uint8Array {
  const length =
    body.length < 0x80 ? [body.length] : body.length < 0x100 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 0xff];
  return Uint8Array.from([tag, ...length, ...body]);
}

function concat(parts: Uint8Array[]): Uint8Array {
  return Uint8Array.from(parts.flatMap((p) => [...p]));
}

/** NameConstraints with the private IPv4 ranges and the name "localhost" permitted. */
function nameConstraints(): x509.Extension {
  const subtrees = PERMITTED.map(([a, b, c, d, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    const ip = Uint8Array.from([a, b, c, d, mask >>> 24, (mask >>> 16) & 0xff, (mask >>> 8) & 0xff, mask & 0xff]);
    return tlv(0x30, tlv(0x87, ip));
  });
  subtrees.push(tlv(0x30, tlv(0x82, new TextEncoder().encode('localhost'))));
  const der = tlv(0x30, tlv(0xa0, concat(subtrees)));
  return new x509.Extension('2.5.29.30', true, Buffer.from(der));
}

// ---- Files --------------------------------------------------------------------------------

async function exportKey(key: CryptoKey): Promise<string> {
  const der = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', key));
  return `-----BEGIN PRIVATE KEY-----\n${der.toString('base64').replace(/.{64}/g, '$&\n').trimEnd()}\n-----END PRIVATE KEY-----\n`;
}

async function importKey(pem: string): Promise<CryptoKey> {
  const der = Buffer.from(pem.replace(/-----[^-]+-----|\s/g, ''), 'base64');
  return (await webcrypto.subtle.importKey('pkcs8', der, KEY_ALGORITHM, false, ['sign']));
}

function write(file: string, text: string): void {
  writeFileSync(file, text, { mode: 0o600 });
}

function fingerprint(der: ArrayBuffer | Buffer): string {
  return createHash('sha256')
    .update(Buffer.from(der as ArrayBuffer))
    .digest('hex')
    .toUpperCase()
    .match(/../g)!
    .join(':');
}

async function newAuthority(dir: string, now: Date): Promise<{ key: CryptoKey; cert: x509.X509Certificate }> {
  const keys = (await webcrypto.subtle.generateKey(KEY_ALGORITHM, true, ['sign', 'verify']));
  // The machine's name tells the owner which computer this is in a phone's settings.
  const name = `Warsha on ${hostname().replace(/[,=+<>#;"\\]/g, ' ').slice(0, 40) || 'this computer'}`;
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    name: `CN=${name}, O=Warsha`,
    keys,
    signingAlgorithm: SIGNING,
    notBefore: new Date(now.getTime() - DAY_MS),
    notAfter: new Date(now.getTime() + CA_YEARS * 365 * DAY_MS),
    extensions: [
      new x509.BasicConstraintsExtension(true, 0, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
      nameConstraints(),
    ],
  });
  write(join(dir, 'ca.key'), await exportKey(keys.privateKey));
  write(join(dir, 'ca.crt'), cert.toString('pem'));
  return { key: keys.privateKey, cert };
}

async function newServerCert(
  dir: string,
  authority: { key: CryptoKey; cert: x509.X509Certificate },
  addresses: string[],
  now: Date,
): Promise<{ key: string; cert: string }> {
  const keys = (await webcrypto.subtle.generateKey(KEY_ALGORITHM, true, ['sign', 'verify']));
  const cert = await x509.X509CertificateGenerator.create({
    subject: 'CN=Warsha node',
    issuer: authority.cert.subject,
    publicKey: keys.publicKey,
    signingKey: authority.key,
    signingAlgorithm: SIGNING,
    notBefore: new Date(now.getTime() - DAY_MS),
    notAfter: new Date(now.getTime() + SERVER_DAYS * DAY_MS),
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
      new x509.SubjectAlternativeNameExtension([
        { type: 'dns', value: 'localhost' },
        ...['127.0.0.1', ...addresses].map((value) => ({ type: 'ip' as const, value })),
      ]),
      await x509.AuthorityKeyIdentifierExtension.create(authority.cert, false),
    ],
  });
  const pair = { key: await exportKey(keys.privateKey), cert: `${cert.toString('pem')}\n${authority.cert.toString('pem')}\n` };
  write(join(dir, 'server.key'), pair.key);
  write(join(dir, 'server.crt'), pair.cert);
  write(join(dir, 'server.json'), JSON.stringify({ addresses, ca: fingerprint(authority.cert.rawData) }));
  return pair;
}

/**
 * The node's own certificate authority, made once, and a server certificate for the
 * addresses it has now, made again when they change or the old one nears its end. All of
 * it stays in the data folder, readable by this user only.
 */
export async function ensureTls(dataDir: string, addresses: string[], now = new Date()): Promise<NodeTls> {
  const dir = join(dataDir, 'tls');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const authority =
    existsSync(join(dir, 'ca.key')) && existsSync(join(dir, 'ca.crt'))
      ? { key: await importKey(readFileSync(join(dir, 'ca.key'), 'utf8')), cert: new x509.X509Certificate(readFileSync(join(dir, 'ca.crt'), 'utf8')) }
      : await newAuthority(dir, now);
  const caFingerprint = fingerprint(authority.cert.rawData);

  let server: { key: string; cert: string } | null = null;
  try {
    const meta = JSON.parse(readFileSync(join(dir, 'server.json'), 'utf8')) as { addresses: string[]; ca: string };
    const cert = new x509.X509Certificate(readFileSync(join(dir, 'server.crt'), 'utf8'));
    const fresh = cert.notAfter.getTime() - now.getTime() > RENEW_DAYS * DAY_MS;
    if (fresh && meta.ca === caFingerprint && meta.addresses.join(',') === addresses.join(',')) {
      server = { key: readFileSync(join(dir, 'server.key'), 'utf8'), cert: readFileSync(join(dir, 'server.crt'), 'utf8') };
    }
  } catch {
    server = null;
  }
  server ??= await newServerCert(dir, authority, addresses, now);

  return {
    caPem: authority.cert.toString('pem'),
    caDer: Buffer.from(authority.cert.rawData),
    caFingerprint,
    caName: authority.cert.subjectName.getField('CN')[0] ?? 'Warsha',
    key: server.key,
    cert: server.cert,
    addresses,
  };
}
