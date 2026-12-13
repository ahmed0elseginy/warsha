import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Delivery, TriggerView } from '@warsha/contracts';
import type { RelayedReply, RelayedRequest } from './network/relayPreviews.js';
import type { ProjectRuntime } from './runtime.js';
import { deliveryEventId, fire, recordDelivery, stillGoing } from './triggers.js';

/**
 * Stage 11: webhooks. A service posts to `<relay>/w/<route>/<hookId>`; the relay passes the
 * call to this node over its own link, and it lands here. Nothing here trusts the call until
 * its signature matches the webhook's secret. Even then what it says is data from outside:
 * it goes to the agent marked as such, never as the owner's words.
 */

/** GitHub caps deliveries at 25 MB; work triggers do not need more than this. */
export const MAX_DELIVERY = 1024 * 1024;
const KEPT_PAYLOAD = 32_768;
/** A refused call is recorded at most once a minute per webhook, so strangers cannot flood the record. */
const REFUSED_EVERY_MS = 60_000;
/** GitHub's associations that mean "one of us". */
const MEMBERS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

export const secretRef = (triggerId: string): string => `hook:${triggerId}`;

export interface HookDeps {
  /** The ready projects' runtimes. */
  runtimes(): ProjectRuntime[];
  /** The webhook's secret, or null when none was made or it cannot be opened. */
  secret(triggerId: string, hookId: string): string | null;
  /** This node's route at the relay; a call meant for another is refused. */
  route(): string | null;
  now(): number;
}

/** `sha256=<hex>` over the body with the secret, as GitHub and most senders sign. */
export function signatureMatches(secret: string, body: Buffer, header: string | undefined): boolean {
  if (!header?.startsWith('sha256=')) return false;
  const given = Buffer.from(header.slice(7), 'hex');
  const wanted = createHmac('sha256', secret).update(body).digest();
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

const text = (value: unknown, max = 120): string | null => (typeof value === 'string' && value.trim() ? value.trim().replace(/\s+/g, ' ').slice(0, max) : null);

/** What a GitHub event says, in a line, and who sent it and whether they belong to the repository. */
export function readGithub(event: string, json: Record<string, unknown>): { summary: string; from: string | null; member: boolean } {
  const pick = (key: string) => (json[key] && typeof json[key] === 'object' ? (json[key] as Record<string, unknown>) : null);
  const issue = pick('issue');
  const pull = pick('pull_request');
  const comment = pick('comment');
  const review = pick('review');
  const action = text(json.action, 40);
  const from = text(pick('sender')?.login, 100);
  // The association describes the author of the thing, not whoever sent the event. It counts
  // only when the two are the same person; anything else waits for the owner.
  const thing = comment ?? review ?? pull ?? issue;
  const association = text(thing?.author_association, 40);
  const author = text((thing?.user as Record<string, unknown> | undefined)?.login, 100);
  let summary: string;
  if (pull) summary = `Pull request #${String(pull.number)} ${action ?? 'changed'}: ${text(pull.title) ?? ''}`;
  else if (issue) summary = `${comment ? 'Comment on issue' : 'Issue'} #${String(issue.number)} ${comment ? '' : (action ?? 'changed')}${comment ? '' : ': '}${text(issue.title) ?? ''}`.replace(/\s+/g, ' ');
  else if (event === 'push') summary = `Push to ${text(json.ref, 100) ?? 'a branch'}`;
  else summary = `${event}${action ? ` ${action}` : ''}`;
  return { summary: summary.trim().slice(0, 300), from, member: association !== null && MEMBERS.has(association) && from !== null && author === from };
}

/** Reads the body up to the limit; null when it is longer. */
async function readBody(request: RelayedRequest): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.body as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_DELIVERY) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function answer(reply: RelayedReply, status: number, message: string): void {
  reply.head(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  reply.body.end(`${message}\n`);
}

/** Handles one call to a webhook address. Always answers, and never says more than it must. */
export async function handleHook(deps: HookDeps, request: RelayedRequest, reply: RelayedReply): Promise<void> {
  const match = /^\/w\/([A-Za-z0-9_-]{22})\/([A-Za-z0-9_-]{24})$/.exec(request.url.split('?')[0] ?? '');
  if (!match || match[1] !== deps.route()) return answer(reply, 404, 'Not found.');
  if (request.method !== 'POST') return answer(reply, 405, 'Webhooks are sent with POST.');
  const hookId = match[2]!;
  let found: { runtime: ProjectRuntime; trigger: TriggerView } | null = null;
  for (const runtime of deps.runtimes()) {
    const trigger = runtime.state.triggers.find((t) => t.hook?.id === hookId);
    if (trigger) found = { runtime, trigger };
  }
  if (!found) return answer(reply, 404, 'Not found.');
  const { runtime } = found;
  const triggerId = found.trigger.id;
  const body = await readBody(request);
  if (body === null) return answer(reply, 413, `A delivery can be at most ${MAX_DELIVERY / 1024} kB.`);

  const header = (name: string) => {
    const value = request.headers[name];
    return Array.isArray(value) ? value[0] : value;
  };
  const secret = deps.secret(triggerId, hookId);
  const signed = secret !== null && signatureMatches(secret, body, header('x-hub-signature-256'));
  if (!signed) {
    runtime.store.transact((tx) => {
      const trigger = tx.state.triggers.find((t) => t.id === triggerId);
      if (!trigger) return;
      const last = [...trigger.firings].reverse().find((f) => f.outcome === 'refused');
      if (last && deps.now() - Date.parse(last.at) < REFUSED_EVERY_MS) return;
      const refused: Delivery = { id: `refused-${deps.now()}`, summary: 'A call that was not signed with the secret', from: null, payload: null };
      recordDelivery(tx, trigger, refused, 'refused', secret === null ? 'no_secret' : 'bad_signature', secret === null ? 'Refused: no secret has been made for this webhook yet.' : 'Refused: the signature did not match the secret.');
    });
    return answer(reply, 401, 'The signature does not match.');
  }

  let json: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(body.toString('utf8'));
    json = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : { value: parsed };
  } catch {
    return answer(reply, 400, 'A delivery must be JSON.');
  }
  // The delivery id header is not covered by the signature, so a repeat is known by the signed
  // body itself: the same body twice is a replay, whatever id it comes with.
  const bodyHash = createHash('sha256').update(body).digest('hex');
  const deliveryId = text(header('x-github-delivery'), 200) ?? text(header('x-warsha-delivery'), 200) ?? bodyHash;
  const event = text(header('x-github-event'), 60) ?? 'delivery';
  const source = found.trigger.hook?.source ?? 'generic';
  const read = source === 'github' ? readGithub(event, json) : { summary: text(json.summary, 300) ?? text(json.title, 300) ?? 'A delivery', from: text(json.from, 100), member: true };
  const raw = body.toString('utf8');
  const delivery: Delivery = { id: deliveryId, summary: read.summary, from: read.from, payload: raw.length > KEPT_PAYLOAD ? `${raw.slice(0, KEPT_PAYLOAD - 40)}\n[cut: the delivery was longer]` : raw };

  const result = runtime.store.transact((tx): { status: number; text: string } => {
    const trigger = tx.state.triggers.find((t) => t.id === triggerId);
    if (!trigger?.hook) return { status: 404, text: 'Not found.' };
    const firstId = deliveryEventId(trigger.id, bodyHash);
    // A different body under an id already used would make Start work ambiguous: refuse it as a replay too.
    if (tx.hasEvent(firstId) || trigger.firings.some((f) => f.delivery?.id === delivery.id && f.reason !== 'duplicate')) {
      recordDelivery(tx, trigger, { ...delivery, payload: null }, 'ignored', 'duplicate', 'Ignored: the same delivery came twice.');
      return { status: 200, text: 'Already received.' };
    }
    const once = { id: firstId };
    if (source === 'github' && event === 'ping') {
      recordDelivery(tx, trigger, { ...delivery, summary: 'GitHub says the webhook is set up', payload: null }, 'ignored', 'ping', 'GitHub checked the address. Nothing to do.', once);
      return { status: 200, text: 'Ready.' };
    }
    if (trigger.paused) {
      recordDelivery(tx, trigger, delivery, 'ignored', 'paused', 'Ignored: the webhook is paused.', once);
      return { status: 202, text: 'Received; the webhook is paused.' };
    }
    if (read.member && trigger.hook.members && !stillGoing(tx.state, trigger)) {
      fire(tx, trigger, { scheduledFor: null, missed: 0, late: false, delivery: { delivery, reason: 'from_member', eventId: firstId } });
      return { status: 202, text: 'Received.' };
    }
    if (read.member ? trigger.hook.members : trigger.hook.others) {
      const why = read.member ? 'still_going' : 'from_other';
      const detail = read.member ? 'Waits for you: the run before was still going.' : `Waits for you: ${read.from ? `${read.from} is` : 'the sender is'} not a member of the repository.`;
      recordDelivery(tx, trigger, delivery, 'waiting', why, detail, once);
      return { status: 202, text: 'Received; it waits for the owner.' };
    }
    recordDelivery(tx, trigger, delivery, 'ignored', 'not_allowed', read.member ? 'Ignored: deliveries from members are switched off.' : 'Ignored: deliveries from people outside the repository are switched off.', once);
    return { status: 202, text: 'Received.' };
  });
  answer(reply, result.status, result.text);
}
