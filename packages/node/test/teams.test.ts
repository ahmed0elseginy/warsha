import { generateKeyPair } from '@warsha/client-runtime';
import { parseCommand, type CommandInput, type NodeState } from '@warsha/contracts';
import { describe, expect, it } from 'vitest';
import type { AuthedClient } from '../src/core.js';
import { codexAdapter } from '../src/engines/codex.js';
import { makeRepo, openWorkshop, type Workshop } from './workshop.js';


/** A workshop with two projects, Shop and Blog, and Sara invited to Shop only. */
async function teamWorkshop(role: 'view' | 'answer' | 'operate' = 'operate') {
  // Codex is here as an engine the sandbox cannot wrap; nothing runs it.
  const shop = await openWorkshop({ engines: [codexAdapter()] });
  const blogId = shop.run({ type: 'project.create', payload: { name: 'Blog', path: makeRepo() } }).projectId;
  await shop.node.core.settled(blogId);
  const invite = shop.run({ type: 'person.invite', payload: { name: 'Sara', role, projects: [shop.projectId] } });
  return { shop, blogId, invite, core: shop.node.core };
}

async function join(shop: Workshop, code: string, deviceName = 'Sara laptop'): Promise<AuthedClient> {
  const keys = await generateKeyPair();
  const paired = shop.node.core.pair(code, keys.publicKey, deviceName);
  if (!paired.ok) throw new Error(paired.message);
  return paired.client;
}

let n = 0;
function as(shop: Workshop, client: AuthedClient, command: CommandInput) {
  n += 1;
  const parsed = parseCommand(command);
  if (!parsed.ok) throw new Error(parsed.message);
  return shop.node.core.execute(client, `team-${n}`, parsed.command);
}
const codeOf = (receipt: ReturnType<typeof as>) => (receipt.status === 'rejected' ? receipt.error.code : 'accepted');

function watchNode(shop: Workshop, client: AuthedClient) {
  let state: NodeState | null = null;
  const events: string[] = [];
  const result = shop.node.core.subscribe('node', undefined, {
    snapshot: (_t, _s, s) => (state = s as NodeState),
    event: (_t, e) => events.push(e.type),
  }, client);
  return { result, state: () => state, events };
}

describe('teams', () => {
  it('an invite tells who joins and to what, then joins one device as that person', async () => {
    const { shop, invite, core } = await teamWorkshop('answer');

    const peek = core.peekInvite(invite.code);
    expect(peek).toMatchObject({ ok: true, invite: { person: 'Sara', role: 'answer', projects: ['Shop'] } });

    const sara = await join(shop, invite.code);
    expect(sara).toMatchObject({ scope: 'answer', personId: invite.personId });
    // It works once.
    const keys = await generateKeyPair();
    expect(core.pair(invite.code, keys.publicKey, 'Again').ok).toBe(false);

    const person = core.nodeState().people.find((p) => p.id === invite.personId);
    expect(person).toMatchObject({ name: 'Sara', joined: true, inviteExpiresAt: null });
  });

  it('shows a teammate only their projects, their devices and their teammates', async () => {
    const { shop, invite, blogId } = await teamWorkshop();
    shop.run({ type: 'person.invite', payload: { name: 'Omar', role: 'view', projects: [blogId] } });
    const sara = await join(shop, invite.code);

    const watch = watchNode(shop, sara);
    expect(watch.result.ok).toBe(true);
    const state = watch.state()!;
    expect(state.projects.map((p) => p.name)).toEqual(['Shop']);
    expect(state.clients.map((c) => c.name)).toEqual(['Sara laptop']);
    expect(state.people.map((p) => p.name)).toEqual(['Sara']);
    expect(state.you.personId).toBe(invite.personId);
    expect(state.services).toEqual([]);

    // A change elsewhere reaches them as a fresh cut, never as the raw event.
    shop.run({ type: 'project.rename', payload: { projectId: blogId, name: 'Journal' } });
    expect(watch.events).toEqual([]);
    expect(JSON.stringify(watch.state())).not.toContain('Journal');
  });

  it('keeps a teammate out of other projects and node-wide settings', async () => {
    const { shop, invite, blogId, core } = await teamWorkshop();
    const sara = await join(shop, invite.code);

    expect(codeOf(as(shop, sara, { type: 'project.create', payload: { name: 'Mine', path: makeRepo() } }))).toBe('owner_only');
    expect(codeOf(as(shop, sara, { type: 'person.invite', payload: { name: 'Eve', role: 'operate', projects: [blogId] } }))).toBe('owner_only');
    expect(codeOf(as(shop, sara, { type: 'task.create', payload: { projectId: blogId, title: 'Sneak', description: '', start: false } }))).toBe('project_not_found');
    expect(codeOf(as(shop, sara, { type: 'task.create', payload: { projectId: shop.projectId, title: 'Fix the cart', description: '', start: false } }))).toBe('accepted');
    // Full access is outside the sandbox: the owner's call alone.
    const agent = { name: 'Fil', role: 'docs', engine: 'demo', stageKey: null } as const;
    expect(codeOf(as(shop, sara, { type: 'agent.add', payload: { projectId: shop.projectId, agent: { ...agent, permissionMode: 'full-access' } } }))).toBe('owner_only');
    const added = as(shop, sara, { type: 'agent.add', payload: { projectId: shop.projectId, agent } });
    expect(added.status).toBe('accepted');
    const agentId = (added as { result: { agentId: string } }).result.agentId;
    expect(codeOf(as(shop, sara, { type: 'agent.update', payload: { projectId: shop.projectId, agentId, patch: { permissionMode: 'full-access' } } }))).toBe('owner_only');
    // An engine the sandbox cannot wrap is too.
    expect(codeOf(as(shop, sara, { type: 'agent.update', payload: { projectId: shop.projectId, agentId, patch: { engine: 'codex' } } }))).toBe('owner_only');
    expect(codeOf(as(shop, sara, { type: 'agent.add', payload: { projectId: shop.projectId, agent: { ...agent, name: 'Naml', engine: 'codex' } } }))).toBe('owner_only');
    // So are the guard rails: the sandbox and the token caps that spend the owner's money.
    const limits = shop.state().limits;
    expect(codeOf(as(shop, sara, { type: 'limits.set', payload: { projectId: shop.projectId, limits: { ...limits, sandbox: false } } }))).toBe('owner_only');
    expect(codeOf(as(shop, sara, { type: 'limits.set', payload: { projectId: shop.projectId, limits: { ...limits, projectTokensPerDay: null } } }))).toBe('owner_only');
    expect(shop.state().limits).toEqual(limits);
    // And triggers, which start work by themselves; a webhook's secret would outlast the person.
    for (const type of ['trigger.pause', 'trigger.remove', 'trigger.run'] as const) {
      const payload = type === 'trigger.pause' ? { projectId: shop.projectId, triggerId: 'any', paused: true } : { projectId: shop.projectId, triggerId: 'any' };
      expect(codeOf(as(shop, sara, { type, payload } as CommandInput)), type).toBe('owner_only');
    }
    // Every trigger command but deciding on a waiting call, webhooks included.
    const { projectDomainCommands } = await import('@warsha/contracts');
    const blocked = (type: string) => shop.node.core.execute(sara, `t-${type}`, { type, payload: { projectId: shop.projectId } } as never);
    for (const type of Object.keys(projectDomainCommands).filter((k) => k.startsWith('trigger.') && k !== 'trigger.delivery')) {
      const receipt = blocked(type);
      expect(receipt.status === 'rejected' ? receipt.error.code : 'accepted', type).toBe('owner_only');
    }
    expect(await core.query(sara, 'trigger.secret', { projectId: shop.projectId, triggerId: 'any' })).toMatchObject({ ok: false });

    expect(core.subscribe(`project:${blogId}`, undefined, { snapshot: () => {}, event: () => {} }, sara)).toMatchObject({ ok: false, code: 'unknown_topic' });
    expect(core.subscribe(`project:${shop.projectId}`, undefined, { snapshot: () => {}, event: () => {} }, sara).ok).toBe(true);
    expect(await core.query(sara, 'node.network', {})).toMatchObject({ ok: false });
  });

  it('marks what a teammate says with their name', async () => {
    const { shop, invite } = await teamWorkshop();
    const sara = await join(shop, invite.code);
    const agentId = shop.addAgent('Naml', 'backend', null);

    as(shop, sara, { type: 'message.send', payload: { projectId: shop.projectId, agentId, body: 'Please check the cart' } });
    shop.run({ type: 'message.send', payload: { projectId: shop.projectId, agentId, body: 'And the totals' } });

    const sent = shop.state().messages.filter((m) => m.from.kind === 'human');
    expect(sent.map((m) => [m.body, m.from.kind === 'human' ? (m.from.personId ?? null) : 'x'])).toEqual([
      ['Please check the cart', invite.personId],
      ['And the totals', null],
    ]);
    await shop.settled();
  });

  it("a teammate's role follows the person, and a change reconnects their devices", async () => {
    const { shop, invite, core } = await teamWorkshop('operate');
    const sara = await join(shop, invite.code);
    const reconnected: string[] = [];
    core.onAccessChanged((id) => reconnected.push(id));

    shop.run({ type: 'person.update', payload: { personId: invite.personId, role: 'view', projects: [shop.projectId] } });

    expect(core.currentClient(sara.id)).toMatchObject({ scope: 'view' });
    expect(reconnected).toEqual([sara.id]);
    expect(codeOf(as(shop, core.currentClient(sara.id)!, { type: 'task.create', payload: { projectId: shop.projectId, title: 'X', description: '', start: false } }))).toBe('forbidden');
  });

  it('a teammate adds and ends only devices of their own', async () => {
    const { shop, invite } = await teamWorkshop('answer');
    const sara = await join(shop, invite.code);

    const receipt = as(shop, sara, { type: 'pairing.createCode', payload: { scope: 'operate' } });
    expect(receipt.status).toBe('accepted');
    const phone = await join(shop, (receipt as { result: { code: string } }).result.code, 'Sara phone');
    // Asking for more than their role gives them their role.
    expect(phone).toMatchObject({ scope: 'answer', personId: invite.personId });

    const ownerDevice = shop.node.core.nodeState().clients.find((c) => c.personId === null);
    if (ownerDevice) expect(codeOf(as(shop, sara, { type: 'client.revoke', payload: { clientId: ownerDevice.id } }))).toBe('unknown_client');
    expect(codeOf(as(shop, sara, { type: 'client.revoke', payload: { clientId: phone.id } }))).toBe('accepted');
  });

  it('removing someone ends their devices and their open invite', async () => {
    const { shop, invite, core } = await teamWorkshop();
    const sara = await join(shop, invite.code);
    const again = shop.run({ type: 'person.reinvite', payload: { personId: invite.personId } });

    shop.run({ type: 'person.remove', payload: { personId: invite.personId } });

    expect(core.currentClient(sara.id)).toBeNull();
    expect(core.nodeState().clients.find((c) => c.id === sara.id)?.revoked).toBe(true);
    expect(core.peekInvite(again.code).ok).toBe(false);
    expect(core.nodeState().people).toEqual([]);
    expect(codeOf(as(shop, sara, { type: 'task.create', payload: { projectId: shop.projectId, title: 'X', description: '', start: false } }))).toBe('revoked');
  });

  it('refuses an invite to an unknown project or a second person with the same name', async () => {
    const { shop } = await teamWorkshop();
    expect(shop.refuse({ type: 'person.invite', payload: { name: 'Lina', role: 'view', projects: ['nope'] } })).toBe('project_not_found');
    expect(shop.refuse({ type: 'person.invite', payload: { name: 'sara', role: 'view', projects: [shop.projectId] } })).toBe('name_in_use');
  });

  it('a plain pairing code reveals nothing when peeked', async () => {
    const { shop, core } = await teamWorkshop();
    const code = shop.run({ type: 'pairing.createCode', payload: { scope: 'view' } }).code;
    expect(core.peekInvite(code)).toEqual({ ok: true, invite: null });
    expect(core.peekInvite('AAAA-AAAA').ok).toBe(false);
  });
});
