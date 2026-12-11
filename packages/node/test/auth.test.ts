import { generateKeyPair, sign, type Identity } from '@warsha/client-runtime';
import { authChallenge } from '@warsha/contracts';
import { describe, expect, it } from 'vitest';
import { newNonce } from '../src/auth.js';
import { NodeCore, type AuthedClient } from '../src/core.js';
import { DAY, fakeClock, MINUTE, onCleanup, tempDir } from './helpers.js';

const operator: AuthedClient = { id: 'client-op', scope: 'operate' };

function setup() {
  const clock = fakeClock();
  const core = new NodeCore({ dataDir: tempDir(), now: clock.now });
  onCleanup(() => core.close());
  let n = 0;
  const newCode = (scope: 'view' | 'answer' | 'operate' = 'view'): string => {
    n += 1;
    const receipt = core.execute(operator, `code-${n}`, { type: 'pairing.createCode', payload: { scope } });
    return (receipt as { result: { code: string } }).result.code;
  };
  return { clock, core, newCode };
}

async function signIn(core: NodeCore, clientId: string, privateKey: Identity['privateKey']) {
  const nonce = newNonce();
  return core.authenticate(clientId, nonce, await sign(privateKey, authChallenge(nonce)));
}

describe('pairing', () => {
  it('gives the scope the code was made for, once', async () => {
    const { core, newCode } = setup();
    const keys = await generateKeyPair();
    const code = newCode('answer');

    const paired = core.pair(code.toLowerCase().replace('-', ' '), keys.publicKey, 'Phone');
    expect(paired).toMatchObject({ ok: true, client: { scope: 'answer' } });

    expect(core.pair(code, keys.publicKey, 'Second phone')).toMatchObject({ ok: false, code: 'pairing_failed' });
    expect(core.nodeState().clients.map((c) => c.name)).toEqual(['Phone']);
  });

  it('refuses a code after five minutes', async () => {
    const { clock, core, newCode } = setup();
    const keys = await generateKeyPair();
    const code = newCode();

    clock.advance(5 * MINUTE + 1);

    expect(core.pair(code, keys.publicKey, 'Phone')).toMatchObject({ ok: false, code: 'pairing_failed' });
  });

  it('voids open codes after five wrong guesses', async () => {
    const { core, newCode } = setup();
    const keys = await generateKeyPair();
    const code = newCode('operate');

    for (let i = 0; i < 5; i += 1) {
      expect(core.pair('AAAA-AAAA', keys.publicKey, 'Guesser').ok).toBe(false);
    }

    expect(core.pair(code, keys.publicKey, 'Guesser')).toMatchObject({ ok: false, code: 'pairing_failed' });
    // A code made afterwards is not affected by the earlier guesses.
    expect(core.pair(newCode(), keys.publicKey, 'Phone').ok).toBe(true);
  });

  it('never stores or publishes the code itself', async () => {
    const { core, newCode } = setup();
    const seen: unknown[] = [];
    core.subscribe('node', undefined, { snapshot: (_t, _s, state) => seen.push(state), event: (_t, e) => seen.push(e) });
    const code = newCode();
    const keys = await generateKeyPair();
    core.pair(code, keys.publicKey, 'Phone');

    const published = JSON.stringify(seen);
    expect(published).toContain('client.paired');
    expect(published).not.toContain('pairing.');
    expect(published).not.toContain(code);
    expect(published).not.toContain(code.replace('-', ''));
  });
});

describe('signing in', () => {
  it('accepts the paired key and refuses any other', async () => {
    const { core, newCode } = setup();
    const keys = await generateKeyPair();
    const stranger = await generateKeyPair();
    const paired = core.pair(newCode(), keys.publicKey, 'Phone');
    if (!paired.ok) throw new Error('pairing failed');

    expect(await signIn(core, paired.client.id, keys.privateKey)).toMatchObject({ ok: true, client: { scope: 'view' } });
    expect(await signIn(core, paired.client.id, stranger.privateKey)).toMatchObject({ ok: false, code: 'bad_signature' });
    expect(await signIn(core, 'no-such-client', keys.privateKey)).toMatchObject({ ok: false, code: 'unknown_client' });
  });

  it('refuses a signature made for another connection', async () => {
    const { core, newCode } = setup();
    const keys = await generateKeyPair();
    const paired = core.pair(newCode(), keys.publicKey, 'Phone');
    if (!paired.ok) throw new Error('pairing failed');

    const replayed = await sign(keys.privateKey, authChallenge(newNonce()));

    expect(core.authenticate(paired.client.id, newNonce(), replayed)).toMatchObject({ ok: false, code: 'bad_signature' });
  });

  it('makes a device pair again after 30 days without a connection', async () => {
    const { clock, core, newCode } = setup();
    const keys = await generateKeyPair();
    const paired = core.pair(newCode(), keys.publicKey, 'Phone');
    if (!paired.ok) throw new Error('pairing failed');

    clock.advance(29 * DAY);
    expect((await signIn(core, paired.client.id, keys.privateKey)).ok).toBe(true);
    clock.advance(29 * DAY);
    expect((await signIn(core, paired.client.id, keys.privateKey)).ok).toBe(true);
    clock.advance(30 * DAY + 1);
    expect(await signIn(core, paired.client.id, keys.privateKey)).toMatchObject({ ok: false, code: 'pairing_expired' });
  });

  it('refuses a revoked device, and protects the command line identity', async () => {
    const { core, newCode } = setup();
    const keys = await generateKeyPair();
    const paired = core.pair(newCode(), keys.publicKey, 'Phone');
    if (!paired.ok) throw new Error('pairing failed');
    const localKeys = await generateKeyPair();
    const localId = core.registerLocalClient(localKeys.publicKey);

    const revoke = (clientId: string, id: string) =>
      core.execute(operator, id, { type: 'client.revoke', payload: { clientId } });
    expect(revoke(paired.client.id, 'r1').status).toBe('accepted');
    expect(revoke(localId, 'r2')).toMatchObject({ status: 'rejected', error: { code: 'cannot_revoke_local' } });

    expect(await signIn(core, paired.client.id, keys.privateKey)).toMatchObject({ ok: false, code: 'revoked' });
    expect(core.currentClient(paired.client.id)).toBeNull();
    expect((await signIn(core, localId, localKeys.privateKey)).ok).toBe(true);
  });

  it('keeps only one command line identity valid', async () => {
    const { core } = setup();
    const first = await generateKeyPair();
    const second = await generateKeyPair();
    const firstId = core.registerLocalClient(first.publicKey);

    const secondId = core.registerLocalClient(second.publicKey);

    expect(await signIn(core, firstId, first.privateKey)).toMatchObject({ ok: false, code: 'revoked' });
    expect((await signIn(core, secondId, second.privateKey)).ok).toBe(true);
  });
});
