import type { AnyEvent, Notifications, ProjectState } from '@warsha/contracts';
import { gateStage } from '@warsha/model';
import * as webpush from 'web-push';

/**
 * The browser makers' push services. A subscription that points anywhere else is refused,
 * so a paired device cannot make the node send requests to an address of its choosing.
 */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /^([a-z0-9-]+\.)*push\.apple\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*notify\.windows\.com$/];

export function isPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && url.port === '' && url.username === '' && PUSH_HOSTS.some((host) => host.test(url.hostname));
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

export function newVapidKeys(): VapidKeys {
  return webpush.generateVAPIDKeys();
}

export interface Notice {
  kind: keyof Notifications;
  title: string;
  body: string;
  /** The app route to open, after the `#`. */
  route: string;
  /** A notice with the same tag replaces the older one on the phone. */
  tag: string;
}

const clip = (text: string, max = 140): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** What a project event means to the owner away from the computer, if anything. */
export function noticeFor(event: AnyEvent, state: ProjectState, projectName: string): Notice | null {
  const p = `/p/${state.projectId}`;
  const agent = (id: string): string => state.agents.find((a) => a.id === id)?.name ?? 'An agent';
  const task = (id: string) => state.tasks.find((t) => t.id === id);
  const prefix = (text: string): string => `${projectName} · ${text}`;
  switch (event.type) {
    case 'question.asked':
      return { kind: 'question', title: prefix(`${agent(event.payload.agentId)} asks`), body: clip(event.payload.text), route: `${p}/questions`, tag: event.payload.questionId };
    case 'permission.requested':
      return {
        kind: 'approval',
        title: prefix(`${agent(event.payload.agentId)} is waiting for you`),
        body: clip(event.payload.summary.split('\n')[0] ?? event.payload.tool),
        route: `${p}/questions`,
        tag: event.payload.requestId,
      };
    case 'task.moved': {
      if (event.payload.to !== gateStage(state)) return null;
      const t = task(event.payload.taskId);
      return { kind: 'review', title: prefix(`${t?.key ?? 'A task'} is ready for review`), body: clip(t?.title ?? ''), route: `${p}/review`, tag: event.payload.taskId };
    }
    case 'turn.ended':
      if (event.payload.outcome !== 'failed') return null;
      return { kind: 'failed', title: prefix(`${agent(event.payload.agentId)} failed`), body: clip(event.payload.error ?? 'The turn failed.'), route: `${p}/agents/${event.payload.agentId}`, tag: event.payload.turnId };
    case 'agent.held':
      return {
        kind: event.payload.reason === 'failures' ? 'failed' : 'budget',
        title: prefix(`${agent(event.payload.agentId)} is on hold`),
        body: clip(event.payload.detail),
        route: `${p}/agents/${event.payload.agentId}`,
        tag: `held-${event.payload.agentId}`,
      };
    case 'task.shipped': {
      const t = task(event.payload.taskId);
      return { kind: 'shipped', title: prefix(`${t?.key ?? 'A task'} shipped`), body: clip(t?.title ?? ''), route: `${p}/tasks`, tag: event.payload.taskId };
    }
    default:
      return null;
  }
}

export interface PushTarget {
  client_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export type SendPush = (target: PushTarget, payload: string, vapid: VapidKeys) => Promise<{ gone: boolean }>;

/** Sends one encrypted notice. The push service sees only its size and when it was sent. */
export const sendWebPush: SendPush = async (target, payload, vapid) => {
  try {
    await webpush.sendNotification({ endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } }, payload, {
      // Required by the push services: a way to reach whoever runs the sender. No domain or
      // address of the owner is sent, so it names the product.
      vapidDetails: { subject: 'mailto:push@warsha.invalid', publicKey: vapid.publicKey, privateKey: vapid.privateKey },
      TTL: 60 * 60,
      urgency: 'high',
      timeout: 10_000,
    });
    return { gone: false };
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode;
    // 404 and 410: the browser dropped the subscription, so it is forgotten.
    if (status === 404 || status === 410) return { gone: true };
    throw error;
  }
};
