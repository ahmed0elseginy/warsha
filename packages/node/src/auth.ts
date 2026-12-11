import { createHmac, createPublicKey, randomBytes, randomInt, verify } from 'node:crypto';
import { authChallenge } from '@warsha/contracts';

/** No I, O, 0 or 1, so a code read aloud or copied by hand is not misread. */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;

export const PAIRING_CODE_TTL_MS = 5 * 60_000;
/** Plan 3.11: a device that has not connected for this long must pair again. */
export const CLIENT_IDLE_LIMIT_MS = 30 * 24 * 60 * 60_000;

export function newNonce(): string {
  return randomBytes(32).toString('base64url');
}

export function newSecret(): string {
  return randomBytes(32).toString('hex');
}

/** A one-time code, shown as XXXX-XXXX. 40 bits, usable for minutes and for five guesses. */
export function newPairingCode(): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/**
 * Only this keyed hash of a code is stored. Without the node's secret the hash cannot be
 * searched for the code, even though the code is short.
 */
export function hashPairingCode(secret: string, code: string): string {
  const normalized = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return createHmac('sha256', Buffer.from(secret, 'hex')).update(normalized).digest('hex');
}

/** True when `signature` is the client's Ed25519 signature over this connection's nonce. */
export function verifyAuth(publicKey: string, nonce: string, signature: string): boolean {
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' });
    const bytes = Buffer.from(signature, 'base64url');
    if (bytes.length !== 64) return false;
    return verify(null, authChallenge(nonce), key, bytes);
  } catch {
    // A key or signature that cannot even be decoded is simply not valid.
    return false;
  }
}
