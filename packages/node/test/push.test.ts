import { generateKeyPair } from '@warsha/client-runtime';
import type { ClientScope } from '@warsha/contracts';
import { describe, expect, it } from 'vitest';
import { isNoticeEndpoint, isPushEndpoint, isUnifiedPushEndpoint, publicOnlyLookup, type PushTarget } from '../src/network/push.js';
import { makeRepo, openWorkshop, type Workshop } from './workshop.js';

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc123';
const KEYS = { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' };

interface Sent {
  target: PushTarget;
  payload: { title: string; body: string; route: string; tag: string };
}

async function setup(gone = false) {
  const sent: Sent[] = [];
  const w = await openWorkshop({
    sendPush: (target, payload) => {
      sent.push({ target, payload: JSON.parse(payload) as Sent['payload'] });
      return Promise.resolve({ gone });
    },
  });
  return { w, sent };
}

let counter = 0;
async function device(w: Workshop, scope: ClientScope) {
  const { code } = w.run({ type: 'pairing.createCode', payload: { scope } });
  const keys = await generateKeyPair();
  const paired = w.node.core.pair(code, keys.publicKey, `Phone ${scope}`);
  if (!paired.ok) throw new Error(paired.message);
  const client = paired.client;
  const as = (type: string, payload: unknown) => {
    counter += 1;
    return w.node.core.execute(client, `push-${counter}`, { type, payload } as never);
  };
  return { client, as };
}

async function toReview(w: Workshop): Promise<void> {
  const { taskId } = w.run({ type: 'task.create', payload: { projectId: w.projectId, title: 'Profile page', description: '', start: false } });
  w.run({ type: 'task.move', payload: { projectId: w.projectId, taskId, to: 'review', reason: null } });
  await w.settled();
}

describe('push notifications', () => {
  it('only accepts the browser makers push services', () => {
    expect(isPushEndpoint(ENDPOINT)).toBe(true);
    expect(isPushEndpoint('https://web.push.apple.com/QGuQyavXutnMbTs')).toBe(true);
    expect(isPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x')).toBe(true);
    for (const bad of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.example/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com:8443/x', 'https://user@fcm.googleapis.com/x', 'not a url']) {
      expect(isPushEndpoint(bad), bad).toBe(false);
    }
  });

  it('accepts a UnifiedPush server by name on the internet, never an address on this computer or network', () => {
    for (const good of ['https://ntfy.sh/upAbC123', 'https://push.example.org:8443/up/x', 'https://ntfy.example.com./upX']) {
      expect(isUnifiedPushEndpoint(good), good).toBe(true);
      expect(isNoticeEndpoint(good), good).toBe(true);
    }
    for (const bad of [
      'http://ntfy.sh/up',
      'https://192.168.1.10/up',
      'https://169.254.169.254/latest',
      'https://[::1]/up',
      'https://localhost/up',
      'https://printer.local/up',
      'https://metadata.google.internal/up',
      'https://router.lan/up',
      'https://intranet/up',
      'https://user:pw@ntfy.sh/up',
      'not a url',
    ]) {
      expect(isUnifiedPushEndpoint(bad), bad).toBe(false);
    }
  });

  it('refuses to connect to a UnifiedPush name that resolves to this computer', async () => {
    const error = await new Promise<NodeJS.ErrnoException | null>((resolve) => publicOnlyLookup!('localhost', {}, (e) => resolve(e)));
    expect(error?.code).toBe('ENOTPUBLIC');
  });

  it('tells a subscribed device when a task reaches review, in a sealed message', async () => {
    const { w, sent } = await setup();
    const phone = await device(w, 'answer');
    expect(phone.as('push.subscribe', { endpoint: 'https://169.254.169.254/latest', ...KEYS }).status).toBe('rejected');
    expect(phone.as('push.subscribe', { endpoint: ENDPOINT, ...KEYS }).status).toBe('accepted');
    // A device that may only look cannot ask to be told things.
    const viewer = await device(w, 'view');
    expect(viewer.as('push.subscribe', { endpoint: ENDPOINT, ...KEYS }).status).toBe('rejected');

    await toReview(w);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.target).toMatchObject({ client_id: phone.client.id, endpoint: ENDPOINT });
    expect(sent[0]!.payload).toMatchObject({ title: 'Shop · T-1 is ready for review', body: 'Profile page', route: `/p/${w.projectId}/review` });
    // The subscription itself never reaches the clients.
    expect(JSON.stringify(w.node.core.nodeState())).not.toContain(ENDPOINT);
  });

  it('follows the owner settings, and stops for a revoked device', async () => {
    const { w, sent } = await setup();
    const phone = await device(w, 'operate');
    phone.as('push.subscribe', { endpoint: ENDPOINT, ...KEYS });
    w.run({ type: 'notifications.set', payload: { review: false } });
    expect(w.node.core.nodeState().notifications).toMatchObject({ review: false, question: true, shipped: false });
    await toReview(w);
    expect(sent).toHaveLength(0);

    w.run({ type: 'notifications.set', payload: { review: true } });
    w.run({ type: 'client.revoke', payload: { clientId: phone.client.id } });
    await toReview(w);
    expect(sent).toHaveLength(0);
  });

  it('forgets a subscription the push service says is gone', async () => {
    const { w, sent } = await setup(true);
    const phone = await device(w, 'answer');
    phone.as('push.subscribe', { endpoint: ENDPOINT, ...KEYS });
    await toReview(w);
    await toReview(w);
    expect(sent).toHaveLength(1);
    const config = await w.node.core.query(phone.client, 'push.config', {});
    expect(config).toMatchObject({ ok: true, data: { subscribed: false } });
  });

  it("tells a teammate only about the projects they see", async () => {
    const { w, sent } = await setup();
    const blogId = w.run({ type: 'project.create', payload: { name: 'Blog', path: makeRepo() } }).projectId;
    await w.node.core.settled(blogId);
    const { personId, code } = w.run({ type: 'person.invite', payload: { name: 'Sara', role: 'answer', projects: [blogId] } });
    const keys = await generateKeyPair();
    const paired = w.node.core.pair(code, keys.publicKey, 'Sara phone');
    if (!paired.ok) throw new Error(paired.message);
    expect(w.node.core.execute(paired.client, 'sara-push', { type: 'push.subscribe', payload: { endpoint: ENDPOINT, ...KEYS } }).status).toBe('accepted');

    await toReview(w);
    expect(sent).toHaveLength(0);

    w.run({ type: 'person.update', payload: { personId, role: 'answer', projects: [blogId, w.projectId] } });
    await toReview(w);
    expect(sent).toHaveLength(1);

    w.run({ type: 'person.update', payload: { personId, role: 'view', projects: [blogId, w.projectId] } });
    await toReview(w);
    expect(sent).toHaveLength(1);
  });
});
