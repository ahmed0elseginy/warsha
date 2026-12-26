import type { ProjectEvent } from '@warsha/contracts';
import { describe, expect, it } from 'vitest';
import { applyProjectEvent, emptyProject } from '../src/project.js';

const projectId = 'p-1';
const agentId = 'a-1';
let seq = 0;
const event = (type: string, payload: unknown): ProjectEvent =>
  ({ seq: ++seq, id: `e-${seq}`, projectId, ownerId: 'o-1', type, payload, actor: { kind: 'client', id: 'c-1' }, commandId: null, at: '2026-12-13T00:00:00.000Z' }) as unknown as ProjectEvent;

describe('the messages a project keeps', () => {
  it('lets old ones go, but never one an agent has not been given yet', () => {
    let state = emptyProject(projectId);
    const sent = (id: string, toAgent: boolean): ProjectEvent =>
      event('message.sent', { messageId: id, from: toAgent ? { kind: 'human' } : { kind: 'agent', agentId }, to: toAgent ? { kind: 'agent', agentId } : { kind: 'human' }, body: 'x', taskId: null, threadId: null });
    state = applyProjectEvent(state, sent('waiting', true));
    for (let i = 0; i < 1100; i += 1) state = applyProjectEvent(state, sent(`m-${i}`, false));
    expect(state.messages).toHaveLength(1000);
    expect(state.messages[0]?.id).toBe('waiting');
    expect(state.messages.at(-1)?.id).toBe('m-1099');
    expect(state.messages.some((m) => m.id === 'm-0')).toBe(false);
  });
});

describe('changing an agent engine', () => {
  it('starts its conversations afresh, since another engine cannot resume them', () => {
    const agent = { id: agentId, name: 'Naml', role: 'backend', engine: 'demo', model: null, permissionMode: 'supervised', instructions: '', stageKey: 'build' };
    let state = emptyProject(projectId);
    state = applyProjectEvent(state, event('agent.added', { agent }));
    state = applyProjectEvent(state, event('thread.created', { threadId: 't-1', agentId, taskId: null }));
    state = applyProjectEvent(state, event('thread.engine_ref_set', { threadId: 't-1', ref: 'demo-123' }));

    // Editing anything else keeps the conversation.
    state = applyProjectEvent(state, event('agent.updated', { agentId, patch: { ...agent, instructions: 'Be brief.' } }));
    expect(state.threads[0]?.engineRef).toBe('demo-123');

    state = applyProjectEvent(state, event('agent.updated', { agentId, patch: { ...agent, engine: 'claude-code' } }));
    expect(state.threads[0]?.engineRef).toBeNull();
  });
});
