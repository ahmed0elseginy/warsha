import { describe, expect, it } from 'vitest';
import { generateKeyPair, sign } from '../src/keys.js';

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

describe('device keys', () => {
  it('makes a key pair whose signatures verify against the public half', async () => {
    const keys = await generateKeyPair();
    const data = new TextEncoder().encode('hello');

    const signature = await sign(keys.privateKey, data);

    expect(keys.publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const publicKey = await crypto.subtle.importKey('raw', fromBase64Url(keys.publicKey), { name: 'Ed25519' }, false, [
      'verify',
    ]);
    expect(await crypto.subtle.verify({ name: 'Ed25519' }, publicKey, fromBase64Url(signature), data)).toBe(true);
    expect(
      await crypto.subtle.verify({ name: 'Ed25519' }, publicKey, fromBase64Url(signature), new TextEncoder().encode('other')),
    ).toBe(false);
  });
});
