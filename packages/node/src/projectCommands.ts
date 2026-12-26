import { randomBytes, randomUUID } from 'node:crypto';
import {
  BACKLOG,
  SHIPPED,
  type Actor,
  type AgentPatch,
  type CommandPayload,
  type CommandResult,
  type CommandType,
  type commandDefs,
  type ProjectState,
} from '@warsha/contracts';
import { gateStage, stageIndex } from '@warsha/model';
import type { z } from 'zod';
import type { EngineRegistry } from './engines/registry.js';
import { redactSecrets } from './redact.js';
import { fire, recordDelivery, stillGoing } from './triggers.js';
import { isTimeZone, nextDue } from '@warsha/model';
import { advanceTask, ensureThread, findAgent, findNote, findTask, MAX_NOTES, moveTask, Rejected, writeNote, type ProjectRuntime, type ProjectTx } from './runtime.js';

export type ProjectCommandType = {
  [K in CommandType]: (typeof commandDefs)[K]['target'] extends 'project' ? K : never;
}[CommandType];

export interface ProjectCtx {
  tx: ProjectTx;
  actor: Actor;
  commandId: string;
  runtime: ProjectRuntime;
  engines: EngineRegistry;
  /** Things to do once the transaction has committed, such as stopping a process. */
  after: (() => void)[];
  /** The teammate who sent it; null for the owner. Kept on what they say and decide. */
  personId?: string | null;
}

export type ProjectHandlers = {
  [K in ProjectCommandType]: (ctx: ProjectCtx, payload: CommandPayload<K>) => CommandResult<K>;
};

const HUMAN = { kind: 'human' } as const;
/** The person who wrote or decided: a teammate by id, or the owner. */
const human = (personId: string | null | undefined) => (personId ? ({ kind: 'human', personId } as const) : HUMAN);
/** Enough for any project; a cap keeps a runaway client from filling the log. */
export const MAX_TRIGGERS = 100;

type TriggerFields = Omit<CommandPayload<'trigger.add'>, 'projectId'>;

function checkTrigger(state: ProjectState, fields: TriggerFields, now: Date, isNew: boolean): void {
  const agent = state.agents.find((a) => a.id === fields.agentId && !a.removed);
  if (!agent) throw new Rejected('agent_not_found', 'There is no such agent in this project.');
  if (!isTimeZone(fields.schedule.timeZone)) throw new Rejected('bad_time_zone', `"${fields.schedule.timeZone}" is not a time zone this computer knows.`);
  const { every, weekday, date } = fields.schedule;
  if (every === 'week' && weekday === null) throw new Rejected('bad_schedule', 'A weekly schedule needs a day of the week.');
  if (every === 'once' && date === null) throw new Rejected('bad_schedule', 'A schedule that runs once needs a date.');
  if (every === 'once' && nextDue(fields.schedule, now) === null) throw new Rejected('in_the_past', 'That date and time has already passed.');
  if (isNew && state.triggers.length >= MAX_TRIGGERS) throw new Rejected('too_many_triggers', `A project can have at most ${MAX_TRIGGERS} triggers.`);
}

function findTrigger(state: ProjectState, triggerId: string) {
  const trigger = state.triggers.find((t) => t.id === triggerId);
  if (!trigger) throw new Rejected('trigger_not_found', 'There is no such trigger.');
  return trigger;
}

function triggerFields(payload: TriggerFields): TriggerFields {
  const { every } = payload.schedule;
  // Keep only what the kind of schedule uses, so a stale weekday cannot linger.
  const schedule = { ...payload.schedule, weekday: every === 'week' ? payload.schedule.weekday : null, date: every === 'once' ? payload.schedule.date : null };
  return { name: payload.name, agentId: payload.agentId, message: payload.message, schedule, onWake: payload.onWake };
}

/**
 * A teammate may put an agent only on an engine the node's sandbox can wrap: one that cannot
 * (Codex today) would run their instructions outside it, as the owner.
 */
function checkConfinable(engines: EngineRegistry, engine: string | undefined, personId: string | null | undefined): void {
  if (!personId || engine === undefined) return;
  if (!engines.get(engine)?.statePaths) {
    throw new Rejected('owner_only', 'This engine runs outside the sandbox. Only the owner of this computer may give it to an agent.');
  }
}

function checkAgentFields(state: ProjectState, engines: EngineRegistry, fields: z.infer<typeof AgentPatch>, selfId: string | null): void {
  if (fields.engine !== undefined && !engines.get(fields.engine)) {
    throw new Rejected('unknown_engine', `This node has no engine "${fields.engine}".`);
  }
  if (fields.name !== undefined) {
    const name = fields.name.toLowerCase();
    if (['owner', 'human', 'user'].includes(name)) throw new Rejected('name_reserved', 'That name is reserved for you.');
    if (state.agents.some((a) => !a.removed && a.id !== selfId && a.name.toLowerCase() === name)) {
      throw new Rejected('name_in_use', `There is already an agent named "${fields.name}".`);
    }
  }
  if (fields.stageKey !== undefined && fields.stageKey !== null) {
    if (!state.stages.some((s) => s.key === fields.stageKey)) {
      throw new Rejected('unknown_stage', `There is no stage "${fields.stageKey}" in this project.`);
    }
    if (fields.stageKey === gateStage(state)) {
      throw new Rejected('gate_is_yours', 'The last stage is your review. No agent can staff it.');
    }
  }
}

export const projectHandlers: ProjectHandlers = {
  'project.setStages': ({ tx, actor, commandId }, payload) => {
    const keys = new Set(payload.stages.map((s) => s.key));
    const task = tx.state.tasks.find((t) => t.stage !== BACKLOG && t.stage !== SHIPPED && !keys.has(t.stage));
    if (task) throw new Rejected('stage_in_use', `${task.key} is at the stage "${task.stage}". Move it first.`);
    const gate = payload.stages.at(-1)?.key;
    const agent = tx.state.agents.find((a) => !a.removed && a.stageKey !== null && (!keys.has(a.stageKey) || a.stageKey === gate));
    if (agent) throw new Rejected('stage_in_use', `${agent.name} staffs the stage "${agent.stageKey}". Change that first.`);
    tx.append('project.stages_set', payload, { actor, commandId });
    return {};
  },

  'agent.add': ({ tx, actor, commandId, engines, personId }, { agent }) => {
    const fields = { ...agent, stageKey: agent.role === 'lead' ? null : agent.stageKey };
    checkAgentFields(tx.state, engines, fields, null);
    checkConfinable(engines, fields.engine, personId);
    const agentId = randomUUID();
    tx.append('agent.added', { agent: { id: agentId, ...fields } }, { actor, commandId });
    return { agentId };
  },

  'agent.update': ({ tx, actor, commandId, engines, personId }, { agentId, patch }) => {
    const current = findAgent(tx.state, agentId);
    const role = patch.role ?? current.role;
    const next = role === 'lead' ? { ...patch, stageKey: null } : patch;
    checkAgentFields(tx.state, engines, next, agentId);
    if (patch.engine !== undefined && patch.engine !== current.engine) checkConfinable(engines, patch.engine, personId);
    tx.append('agent.updated', { agentId, patch: next }, { actor, commandId });
    // Full access never asks, so what the agent is already waiting on is allowed with it.
    if (patch.permissionMode === 'full-access') {
      for (const request of tx.state.permissions.filter((r) => r.agentId === agentId && r.decision === null)) {
        tx.append('permission.resolved', { requestId: request.id, decision: 'allow', reason: null, by: 'human', personId: personId ?? null }, { actor, commandId });
      }
    }
    return {};
  },

  'agent.remove': ({ tx, actor, commandId }, { agentId }) => {
    findAgent(tx.state, agentId);
    tx.append('agent.removed', { agentId }, { actor, commandId });
    return {};
  },

  'agent.release': ({ tx, actor, commandId }, { agentId }) => {
    const agent = findAgent(tx.state, agentId);
    if (!agent.hold) throw new Rejected('not_held', `${agent.name} is not held.`);
    tx.append('agent.released', { agentId, by: 'human' }, { actor, commandId });
    return {};
  },

  'limits.set': ({ tx, actor, commandId, personId }, { limits }) => {
    // The sandbox keeps agents from the owner's keys and files: only the owner turns it on or off.
    if (personId && limits.sandbox !== tx.state.limits.sandbox) {
      throw new Rejected('owner_only', 'Only the owner of this computer may turn the sandbox on or off.');
    }
    tx.append('limits.set', { limits }, { actor, commandId });
    return {};
  },

  'task.release': ({ tx, actor, commandId }, { taskId }) => {
    const task = findTask(tx.state, taskId);
    if (!task.hold) throw new Rejected('not_held', `${task.key} is not held.`);
    tx.append('task.released', { taskId }, { actor, commandId });
    return {};
  },

  'task.create': ({ tx, actor, commandId, personId }, payload) => {
    const taskId = randomUUID();
    const key = `T-${tx.state.nextTaskNumber}`;
    tx.append('task.created', { taskId, key, title: payload.title, description: payload.description, by: human(personId) }, { actor, commandId });
    const first = tx.state.stages[0];
    if (payload.start && first) advanceTask(tx, findTask(tx.state, taskId), first.key, null, human(personId), actor, commandId);
    return { taskId, key };
  },

  'task.start': ({ tx, actor, commandId, personId }, { taskId }) => {
    const task = findTask(tx.state, taskId);
    if (task.stage !== BACKLOG) throw new Rejected('already_started', `${task.key} has already left the backlog.`);
    const first = tx.state.stages[0];
    if (!first) throw new Rejected('no_stages', 'This project has no stages.');
    advanceTask(tx, task, first.key, null, human(personId), actor, commandId);
    return {};
  },

  'task.move': ({ tx, actor, commandId, runtime, after, personId }, { taskId, to, reason }) => {
    const task = findTask(tx.state, taskId);
    const assignee = task.assigneeId;
    moveTask(tx, task, to, reason, human(personId), actor, commandId);
    // Whoever was working on it at the old stage stops. Their work on another task goes on.
    if (assignee) after.push(() => runtime.interrupt(assignee, taskId));
    return {};
  },

  'task.approve': ({ tx, actor, commandId }, { taskId }) => {
    const task = findTask(tx.state, taskId);
    if (task.stage !== gateStage(tx.state)) throw new Rejected('not_at_gate', `${task.key} is not at the review gate.`);
    if (task.publish.state === 'publishing') throw new Rejected('already_publishing', `${task.key} is being published.`);
    if (task.publish.state === 'published') throw new Rejected('already_published', `${task.key} is already published.`);
    tx.append('task.review_approved', { taskId }, { actor, commandId });
    tx.enqueue('task.publish', { taskId });
    return {};
  },

  'task.sendBack': ({ tx, actor, commandId, personId }, { taskId, to, reason }) => {
    const task = findTask(tx.state, taskId);
    if (task.stage !== gateStage(tx.state)) throw new Rejected('not_at_gate', `${task.key} is not at the review gate.`);
    if (to === BACKLOG || stageIndex(tx.state, to) < 0 || stageIndex(tx.state, to) >= stageIndex(tx.state, task.stage)) {
      throw new Rejected('not_earlier', 'Choose an earlier stage of the line.');
    }
    moveTask(tx, task, to, reason, human(personId), actor, commandId);
    return {};
  },

  'task.ship': ({ tx, actor, commandId }, { taskId, how }) => {
    const task = findTask(tx.state, taskId);
    if (task.stage !== gateStage(tx.state) || task.publish.state !== 'published') {
      throw new Rejected('not_published', `${task.key} must be approved at the gate first.`);
    }
    tx.append('task.ship_requested', { taskId, how }, { actor, commandId });
    tx.enqueue('task.ship', { taskId, how });
    return {};
  },

  'task.restoreCheckpoint': ({ tx, actor, commandId }, { taskId, ref }) => {
    const task = findTask(tx.state, taskId);
    if (!task.checkpoints.some((c) => c.ref === ref)) throw new Rejected('checkpoint_not_found', 'There is no such checkpoint.');
    if (tx.state.threads.some((t) => t.taskId === taskId && t.runningTurnId !== null)) {
      throw new Rejected('task_busy', 'An agent is working on this task. Stop it first.');
    }
    tx.append('checkpoint.restore_requested', { taskId, ref }, { actor, commandId });
    tx.enqueue('task.restore', { taskId, ref });
    return {};
  },

  'message.send': ({ tx, actor, commandId, personId }, { agentId, body, taskId }) => {
    findAgent(tx.state, agentId);
    if (taskId !== null) findTask(tx.state, taskId);
    const threadId = ensureThread(tx, agentId, taskId, actor);
    const messageId = randomUUID();
    tx.append('message.sent', { messageId, from: human(personId), to: { kind: 'agent', agentId }, body, taskId, threadId }, { actor, commandId });
    return { messageId };
  },

  'trigger.add': ({ tx, actor, commandId }, payload) => {
    const fields = triggerFields(payload);
    checkTrigger(tx.state, fields, new Date(tx.now), true);
    const triggerId = randomUUID();
    tx.append('trigger.added', { triggerId, kind: 'schedule', ...fields }, { actor, commandId });
    return { triggerId };
  },

  'trigger.add_hook': ({ tx, actor, commandId }, payload) => {
    const fields = { name: payload.name, agentId: payload.agentId, message: payload.message, source: payload.source, members: payload.members, others: payload.others };
    if (!tx.state.agents.some((a) => a.id === fields.agentId && !a.removed)) throw new Rejected('agent_not_found', 'There is no such agent in this project.');
    if (tx.state.triggers.length >= MAX_TRIGGERS) throw new Rejected('too_many_triggers', `A project can have at most ${MAX_TRIGGERS} triggers.`);
    const triggerId = randomUUID();
    // The address's last part: long and random, so it cannot be guessed. The secret still decides.
    const hookId = randomBytes(18).toString('base64url');
    tx.append('trigger.hook_added', { triggerId, hookId, ...fields }, { actor, commandId });
    return { triggerId };
  },

  'trigger.edit_hook': ({ tx, actor, commandId }, payload) => {
    const fields = { triggerId: payload.triggerId, name: payload.name, agentId: payload.agentId, message: payload.message, members: payload.members, others: payload.others };
    if (findTrigger(tx.state, fields.triggerId).kind !== 'webhook') throw new Rejected('not_a_webhook', 'That trigger is not a webhook.');
    if (!tx.state.agents.some((a) => a.id === fields.agentId && !a.removed)) throw new Rejected('agent_not_found', 'There is no such agent in this project.');
    tx.append('trigger.hook_edited', fields, { actor, commandId });
    return {};
  },

  'trigger.delivery': ({ tx, actor, commandId }, { triggerId, deliveryId, decision }) => {
    const trigger = findTrigger(tx.state, triggerId);
    const waiting = trigger.firings.find((f) => f.outcome === 'waiting' && f.delivery?.id === deliveryId);
    if (!waiting?.delivery) throw new Rejected('delivery_not_waiting', 'That delivery is not waiting for you. It may have been started or ignored already.');
    if (decision === 'ignore') {
      recordDelivery(tx, trigger, waiting.delivery, 'ignored', 'ignored_by_owner', 'Ignored by you.', { actor, commandId });
      return {};
    }
    if (stillGoing(tx.state, trigger)) throw new Rejected('still_going', 'The run before is still going. Wait for it to finish.');
    const outcome = fire(tx, trigger, { scheduledFor: null, missed: 0, late: false, delivery: { delivery: waiting.delivery, reason: 'started_by_owner' } }, actor, commandId);
    if (outcome === 'blocked') throw new Rejected('agent_unavailable', 'The agent it goes to is stopped or was removed.');
    return {};
  },

  'trigger.edit': ({ tx, actor, commandId }, payload) => {
    if (findTrigger(tx.state, payload.triggerId).kind !== 'schedule') throw new Rejected('not_a_schedule', 'That trigger is a webhook. Edit it as one.');
    const fields = triggerFields(payload);
    checkTrigger(tx.state, fields, new Date(tx.now), false);
    tx.append('trigger.edited', { triggerId: payload.triggerId, ...fields }, { actor, commandId });
    return {};
  },

  'trigger.pause': ({ tx, actor, commandId }, { triggerId, paused }) => {
    if (findTrigger(tx.state, triggerId).paused !== paused) tx.append('trigger.paused', { triggerId, paused }, { actor, commandId });
    return {};
  },

  'trigger.remove': ({ tx, actor, commandId }, { triggerId }) => {
    findTrigger(tx.state, triggerId);
    tx.append('trigger.removed', { triggerId }, { actor, commandId });
    return {};
  },

  'trigger.run': ({ tx, actor, commandId }, { triggerId }) => {
    const trigger = findTrigger(tx.state, triggerId);
    if (trigger.kind !== 'schedule') throw new Rejected('not_a_schedule', 'A webhook runs when a delivery arrives.');
    if (stillGoing(tx.state, trigger)) throw new Rejected('still_going', 'The run before is still going. Wait for it to finish.');
    fire(tx, trigger, { scheduledFor: null, missed: 0, late: false }, actor, commandId);
    return {};
  },

  'turn.interrupt': ({ runtime, after }, { agentId }) => {
    if (!runtime.isRunning(agentId)) throw new Rejected('not_running', 'That agent is not running anything.');
    after.push(() => runtime.interrupt(agentId));
    return {};
  },

  'thread.clear': ({ tx, actor, commandId, personId }, { threadId }) => {
    const thread = tx.state.threads.find((t) => t.id === threadId);
    if (!thread) throw new Rejected('thread_not_found', 'There is no such conversation.');
    if (personId) throw new Rejected('owner_only', 'Only the owner of this computer may start a conversation over: every teammate shares it.');
    if (thread.runningTurnId) throw new Rejected('still_going', 'The agent is working. Stop it first, then start over.');
    tx.append('thread.cleared', { threadId }, { actor, commandId });
    return {};
  },

  'question.answer': ({ tx, actor, commandId, personId }, { questionId, answer }) => {
    const question = tx.state.questions.find((q) => q.id === questionId);
    if (!question) throw new Rejected('question_not_found', 'There is no such question.');
    if (question.answer !== null) throw new Rejected('already_answered', 'That question was already answered.');
    tx.append('question.answered', { questionId, answer, personId: personId ?? null }, { actor, commandId });
    // The answer reaches the agent as a message, which starts its next turn.
    tx.append(
      'message.sent',
      {
        messageId: randomUUID(),
        from: human(personId),
        to: { kind: 'agent', agentId: question.agentId },
        body: `Answer to your question "${question.text}":\n${answer}`,
        taskId: question.taskId,
        threadId: question.threadId,
      },
      { actor, commandId },
    );
    return {};
  },

  'note.add': ({ tx, actor, commandId, personId }, { title, body }) => writeNote(tx, { kind: 'rule', title, body, by: human(personId), taskId: null }, { actor, commandId }),

  'note.edit': ({ tx, actor, commandId, personId }, { noteId, title, body }) => {
    findNote(tx.state, noteId);
    tx.append('note.edited', { noteId, title: redactSecrets(title), body: redactSecrets(body), by: human(personId) }, { actor, commandId });
    return {};
  },

  'note.forget': ({ tx, actor, commandId }, { noteId }) => {
    if (findNote(tx.state, noteId).forgotten) return {};
    tx.append('note.forgotten', { noteId }, { actor, commandId });
    return {};
  },

  'note.restore': ({ tx, actor, commandId }, { noteId }) => {
    if (!findNote(tx.state, noteId).forgotten) return {};
    if (tx.state.notes.filter((n) => !n.forgotten).length >= MAX_NOTES) {
      throw new Rejected('too_many_notes', `This project already keeps ${MAX_NOTES} notes. Forget one first.`);
    }
    tx.append('note.restored', { noteId }, { actor, commandId });
    return {};
  },

  'permission.resolve': ({ tx, actor, commandId, personId }, { requestId, decision, reason }) => {
    const request = tx.state.permissions.find((r) => r.id === requestId);
    if (!request) throw new Rejected('request_not_found', 'There is no such request.');
    if (request.decision !== null) throw new Rejected('already_decided', 'That request was already decided.');
    tx.append('permission.resolved', { requestId, decision, reason, by: 'human', personId: personId ?? null }, { actor, commandId });
    return {};
  },
};
