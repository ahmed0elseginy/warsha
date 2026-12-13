import type { ProjectEvent } from '@warsha/contracts';
import { describe, expect, it } from 'vitest';
import { applyProjectEvent, emptyProject } from '../src/project.js';

const projectId = 'p-1';
const agentId = 'a-1';
let seq = 0;
const event = (type: string, payload: unknown): ProjectEvent =>
  ({ seq: ++seq, id: `e-${seq}`, projectId, ownerId: 'o-1', type, payload, actor: { kind: 'client', id: 'c-1' }, commandId: null, at: '2026-12-13T00:00:00.000Z' }) as unknown as ProjectEvent;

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
