import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { files } from './paths.js';

/**
 * How another program of the owner's proves that the node on a port is the one for this data
 * folder, before trusting it (the desktop app, before it uses a node already running). Each
 * start writes a fresh secret that only the owner can read; the node answers a challenge with
 * it. A program of another user listening on the port cannot read the secret, so cannot answer.
 */
export const LOCAL_PROOF_PATH = '/local-proof';

export function createLocalProof(dataDir: string): string {
  const secret = randomBytes(32).toString('base64url');
  const file = files.localProof(dataDir);
  writeFileSync(file, `${secret}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return secret;
}

export function readLocalProofSecret(dataDir: string): string | null {
  const file = files.localProof(dataDir);
  if (!existsSync(file)) return null;
  const secret = readFileSync(file, 'utf8').trim();
  return secret === '' ? null : secret;
}

/** A challenge is 64 hexadecimal characters: 32 random bytes from the asker. */
export const NONCE = /^[0-9a-f]{64}$/;

export function proofFor(secret: string, nonce: string): string {
  return createHmac('sha256', secret).update(`warsha-local-proof:${nonce}`).digest('hex');
}

export function proofMatches(secret: string, nonce: string, answer: string): boolean {
  const expected = Buffer.from(proofFor(secret, nonce));
  const given = Buffer.from(answer.trim());
  return given.length === expected.length && timingSafeEqual(given, expected);
}
