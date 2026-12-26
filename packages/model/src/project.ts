import {
  BACKLOG,
  DEFAULT_LIMITS,
  SHIPPED,
  type AgentView,
  type ProjectEvent,
  type ProjectState,
  type TaskView,
  type ThreadView,
} from '@warsha/contracts';

const MAX_MESSAGES = 1000;
const MAX_ANSWERED = 100;
const MAX_CHECKPOINTS = 50;
/** Uses of one note kept in the read model; the count goes on. */
const MAX_NOTE_USES = 20;
const MAX_FIRINGS = 20;
/** Webhooks have no times; the field is kept filled so every trigger has the same shape. */
const HOOK_SCHEDULE = { every: 'once' as const, at: '00:00', weekday: null, date: null, timeZone: 'UTC' };

export function emptyProject(projectId: string): ProjectState {
  return {
    projectId,
    stages: [],
    agents: [],
    tasks: [],
    threads: [],
    messages: [],
    questions: [],
    permissions: [],
    notes: [],
    triggers: [],
    nextTaskNumber: 1,
    nextNoteNumber: 1,
    limits: DEFAULT_LIMITS,
  };
}

function update<T extends { id: string }>(list: T[], id: string, change: (item: T) => T): T[] {
  return list.map((item) => (item.id === id ? change(item) : item));
}

function withoutUndefined<T extends object>(patch: T): Partial<T> {
  return Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) as Partial<T>;
}

/**
 * The project's read model as a function of its events. The node folds the log with this
 * and clients apply live events with the same code, so the two cannot drift apart.
 *
 * It is also the only writer of an agent's status (plan 3.5).
 */
export function applyProjectEvent(state: ProjectState, event: ProjectEvent): ProjectState {
  const next = reduce(state, event);
  if (next.agents === state.agents) return next;
  // A held agent never reads as free to work, whatever else happened to it.
  let changed = false;
  const agents = next.agents.map((a) => {
    if (!a.hold || a.removed || a.status === 'waiting' || a.status === 'working') return a;
    changed = true;
    return { ...a, status: 'waiting' as const, statusReason: a.hold.detail };
  });
  return changed ? { ...next, agents } : next;
}

/** The day of a timestamp in UTC, as YYYY-MM-DD. Token caps count per such day. */
export function dayOf(at: string): string {
  return at.slice(0, 10);
}

/** Tokens an agent has used on the given day. */
export function spentOn(agent: AgentView, day: string): number {
  return agent.spent.day === day ? agent.spent.tokens : 0;
}

function reduce(state: ProjectState, event: ProjectEvent): ProjectState {
  const at = event.at;
  const task = (id: string, change: (task: TaskView) => TaskView): ProjectState => ({
    ...state,
    tasks: update(state.tasks, id, (t) => ({ ...change(t), updatedAt: at })),
  });
  const agentHasOpenQuestion = (s: ProjectState, agentId: string): boolean =>
    s.questions.some((q) => q.agentId === agentId && q.answer === null);
  const agentHasOpenPermission = (s: ProjectState, agentId: string): boolean =>
    s.permissions.some((p) => p.agentId === agentId && p.decision === null);
  const agentIsRunning = (s: ProjectState, agentId: string): boolean =>
    s.threads.some((t) => t.agentId === agentId && t.runningTurnId !== null);

  switch (event.type) {
    case 'project.created':
    case 'project.stages_set':
      return { ...state, stages: event.payload.stages };

    case 'agent.added': {
      const agent: AgentView = {
        ...event.payload.agent,
        // Agents added before efforts existed have none.
        effort: event.payload.agent.effort ?? null,
        status: 'idle',
        statusReason: null,
        currentThreadId: null,
        currentTaskId: null,
        removed: false,
        hold: null,
        failures: 0,
        spent: { day: dayOf(at), tokens: 0 },
        capLiftedDay: null,
      };
      return { ...state, agents: [...state.agents, agent] };
    }
    case 'agent.updated': {
      const before = state.agents.find((a) => a.id === event.payload.agentId);
      const engine = event.payload.patch.engine;
      // A conversation saved by one engine cannot be resumed by another: a new engine starts fresh.
      const switched = before !== undefined && engine !== undefined && engine !== before.engine;
      return {
        ...state,
        agents: update(state.agents, event.payload.agentId, (a) => ({ ...a, ...withoutUndefined(event.payload.patch) })),
        threads: switched ? state.threads.map((t) => (t.agentId === event.payload.agentId ? { ...t, engineRef: null } : t)) : state.threads,
      };
    }
    case 'agent.removed':
      return {
        ...state,
        agents: update(state.agents, event.payload.agentId, (a) => ({
          ...a,
          removed: true,
          status: 'idle',
          statusReason: null,
          currentThreadId: null,
          currentTaskId: null,
          hold: null,
        })),
        tasks: state.tasks.map((t) => (t.assigneeId === event.payload.agentId ? { ...t, assigneeId: null } : t)),
      };
    case 'agent.held': {
      const p = event.payload;
      return {
        ...state,
        agents: update(state.agents, p.agentId, (a) => ({ ...a, hold: { reason: p.reason, detail: p.detail, at } })),
      };
    }
    case 'agent.released': {
      const p = event.payload;
      return {
        ...state,
        agents: update(state.agents, p.agentId, (a) => ({
          ...a,
          hold: null,
          failures: 0,
          // A person's release of a token hold lifts the caps for the rest of that day.
          capLiftedDay: p.by === 'human' && a.hold && a.hold.reason !== 'failures' ? dayOf(at) : a.capLiftedDay,
          status: a.status === 'waiting' && a.statusReason === a.hold?.detail ? 'idle' : a.status,
          statusReason: a.status === 'waiting' && a.statusReason === a.hold?.detail ? null : a.statusReason,
        })),
      };
    }
    case 'limits.set':
      return { ...state, limits: event.payload.limits };
    case 'task.held':
      return task(event.payload.taskId, (t) => ({ ...t, hold: { detail: event.payload.detail, at } }));
    case 'task.released':
      return task(event.payload.taskId, (t) => ({ ...t, hold: null, sendBacks: 0 }));

    case 'task.created': {
      const p = event.payload;
      const created: TaskView = {
        id: p.taskId,
        key: p.key,
        title: p.title,
        description: p.description,
        stage: BACKLOG,
        stageEnteredAt: at,
        sentBack: null,
        assigneeId: null,
        sendBacks: 0,
        hold: null,
        workspace: { state: 'none', path: null, branch: null, baseBranch: null, baseCommit: null, error: null },
        publish: { state: 'none', pushed: false, prUrl: null, note: null, error: null },
        checkpoints: [],
        createdAt: at,
        updatedAt: at,
      };
      return { ...state, tasks: [...state.tasks, created], nextTaskNumber: state.nextTaskNumber + 1 };
    }
    case 'task.moved': {
      const p = event.payload;
      const next = task(p.taskId, (t) => ({
        ...t,
        stage: p.to,
        stageEnteredAt: at,
        sentBack: p.direction === 'back' ? { from: p.from, reason: p.reason ?? '' } : null,
        assigneeId: null,
        // Only agents sending it back count toward the breaker. A person's move clears it.
        sendBacks: p.by.kind !== 'agent' ? 0 : p.direction === 'back' ? t.sendBacks + 1 : t.sendBacks,
        hold: p.by.kind === 'human' ? null : t.hold,
        workspace:
          t.workspace.state === 'none' || t.workspace.state === 'failed'
            ? { ...t.workspace, state: p.to === BACKLOG ? 'none' : 'preparing', error: null }
            : t.workspace,
        publish: p.direction === 'back' ? { ...t.publish, state: 'none', error: null } : t.publish,
      }));
      if (p.by.kind !== 'agent' || p.direction !== 'forward') return next;
      // The agent reported its stage finished: it shows as done until its next turn.
      return { ...next, agents: update(next.agents, p.by.agentId, (a) => ({ ...a, status: 'done', statusReason: null })) };
    }
    case 'task.assigned':
      return task(event.payload.taskId, (t) => ({ ...t, assigneeId: event.payload.agentId }));
    case 'task.workspace_ready': {
      const p = event.payload;
      return task(p.taskId, (t) => ({
        ...t,
        workspace: { state: 'ready', path: p.path, branch: p.branch, baseBranch: p.baseBranch, baseCommit: p.baseCommit, error: null },
      }));
    }
    case 'task.workspace_failed':
      return task(event.payload.taskId, (t) => ({
        ...t,
        workspace: { ...t.workspace, state: 'failed', error: event.payload.error },
      }));
    case 'task.review_approved':
      return task(event.payload.taskId, (t) => ({ ...t, publish: { ...t.publish, state: 'publishing', error: null } }));
    case 'task.published': {
      const p = event.payload;
      return task(p.taskId, (t) => ({
        ...t,
        publish: { state: 'published', pushed: p.pushed, prUrl: p.prUrl, note: p.note, error: null },
      }));
    }
    case 'task.publish_failed':
      return task(event.payload.taskId, (t) => ({
        ...t,
        publish: { ...t.publish, state: 'failed', error: event.payload.error },
      }));
    case 'task.ship_requested':
      return task(event.payload.taskId, (t) => ({ ...t, publish: { ...t.publish, error: null } }));
    case 'task.ship_failed':
      return task(event.payload.taskId, (t) => ({ ...t, publish: { ...t.publish, error: event.payload.error } }));
    case 'task.shipped':
      return task(event.payload.taskId, (t) => ({
        ...t,
        stage: SHIPPED,
        stageEnteredAt: at,
        assigneeId: null,
        sentBack: null,
      }));

    case 'thread.created': {
      const p = event.payload;
      const thread: ThreadView = {
        id: p.threadId,
        agentId: p.agentId,
        taskId: p.taskId,
        engineRef: null,
        runningTurnId: null,
        turns: 0,
        lastOutcome: null,
        lastError: null,
        usage: { inputTokens: 0, outputTokens: 0, costUsd: null },
        sandbox: 'none',
        clearedSeq: 0,
      };
      return { ...state, threads: [...state.threads, thread] };
    }
    case 'thread.engine_ref_set':
      return {
        ...state,
        threads: update(state.threads, event.payload.threadId, (t) => ({ ...t, engineRef: event.payload.ref })),
      };
    case 'thread.item':
      return state;
    case 'thread.cleared': {
      const cleared = state.threads.find((t) => t.id === event.payload.threadId);
      // A failure of this conversation's last turn goes with it.
      const failedHere = (a: AgentView): boolean => cleared?.agentId === a.id && cleared.lastOutcome === 'failed' && a.status === 'failed' && a.statusReason === cleared.lastError;
      return {
        ...state,
        threads: update(state.threads, event.payload.threadId, (t) => ({ ...t, engineRef: null, lastOutcome: null, lastError: null, clearedSeq: event.seq })),
        agents: state.agents.map((a) => (failedHere(a) ? { ...a, status: 'idle', statusReason: null } : a)),
      };
    }

    case 'turn.started': {
      const p = event.payload;
      const thread = state.threads.find((t) => t.id === p.threadId);
      const delivered = new Set(p.messageIds);
      return {
        ...state,
        threads: update(state.threads, p.threadId, (t) => ({ ...t, runningTurnId: p.turnId, turns: t.turns + 1, sandbox: p.sandbox })),
        agents: update(state.agents, p.agentId, (a) => ({
          ...a,
          status: 'working',
          statusReason: null,
          currentThreadId: p.threadId,
          currentTaskId: thread?.taskId ?? null,
        })),
        messages: state.messages.map((m) => (delivered.has(m.id) ? { ...m, deliveredInTurn: p.turnId } : m)),
      };
    }
    case 'turn.ended': {
      const p = event.payload;
      const waiting = agentHasOpenQuestion(state, p.agentId);
      return {
        ...state,
        threads: update(state.threads, p.threadId, (t) => ({
          ...t,
          runningTurnId: null,
          lastOutcome: p.outcome,
          lastError: p.error,
          usage: p.usage
            ? {
                inputTokens: t.usage.inputTokens + p.usage.inputTokens,
                outputTokens: t.usage.outputTokens + p.usage.outputTokens,
                costUsd: p.usage.costUsd === null ? t.usage.costUsd : (t.usage.costUsd ?? 0) + p.usage.costUsd,
              }
            : t.usage,
        })),
        agents: update(state.agents, p.agentId, (before) => {
          const used = p.usage ? p.usage.inputTokens + p.usage.outputTokens : 0;
          const a = {
            ...before,
            spent: { day: dayOf(at), tokens: spentOn(before, dayOf(at)) + used },
            failures: p.outcome === 'failed' ? before.failures + 1 : p.outcome === 'completed' ? 0 : before.failures,
          };
          if (p.outcome === 'failed') {
            return { ...a, status: 'failed', statusReason: p.error ?? 'The turn failed.', currentThreadId: null };
          }
          if (waiting) return { ...a, status: 'waiting', statusReason: 'Waiting for your answer', currentThreadId: null };
          const done = p.outcome === 'completed' && a.status === 'done';
          return { ...a, status: done ? 'done' : 'idle', statusReason: null, currentThreadId: null, currentTaskId: null };
        }),
      };
    }

    case 'checkpoint.saved': {
      const p = event.payload;
      return task(p.taskId, (t) => ({
        ...t,
        checkpoints: [...t.checkpoints, { ref: p.ref, commit: p.commit, turnId: p.turnId, at }].slice(-MAX_CHECKPOINTS),
      }));
    }
    case 'checkpoint.restore_requested':
    case 'checkpoint.restored':
    case 'checkpoint.restore_failed':
      return task(event.payload.taskId, (t) => t);

    case 'message.sent': {
      const p = event.payload;
      const message = {
        id: p.messageId,
        seq: event.seq,
        from: p.from,
        to: p.to,
        body: p.body,
        taskId: p.taskId,
        threadId: p.threadId,
        at,
        deliveredInTurn: null,
        acked: false,
      };
      const messages = [...state.messages, message];
      if (messages.length <= MAX_MESSAGES) return { ...state, messages };
      // Old messages go, but never one an agent has yet to be given: it would be lost unseen.
      let extra = messages.length - MAX_MESSAGES;
      return { ...state, messages: messages.filter((m) => (m.to.kind === 'agent' && m.deliveredInTurn === null) || extra-- <= 0) };
    }
    case 'message.acked':
      return { ...state, messages: update(state.messages, event.payload.messageId, (m) => ({ ...m, acked: true })) };

    case 'note.added': {
      const p = event.payload;
      const note = {
        id: p.noteId,
        key: p.key,
        kind: p.kind,
        title: p.title,
        body: p.body,
        by: p.by,
        taskId: p.taskId,
        createdAt: at,
        editedAt: null,
        forgotten: false,
        useCount: 0,
        uses: [],
      };
      return { ...state, notes: [...state.notes, note], nextNoteNumber: state.nextNoteNumber + 1 };
    }
    case 'note.edited': {
      const p = event.payload;
      return { ...state, notes: update(state.notes, p.noteId, (n) => ({ ...n, title: p.title, body: p.body, editedAt: at })) };
    }
    case 'note.forgotten':
      return { ...state, notes: update(state.notes, event.payload.noteId, (n) => ({ ...n, forgotten: true })) };
    case 'note.restored':
      return { ...state, notes: update(state.notes, event.payload.noteId, (n) => ({ ...n, forgotten: false })) };
    case 'note.used': {
      const p = event.payload;
      const use = { agentId: p.agentId, taskId: p.taskId, how: p.how, at };
      return {
        ...state,
        notes: update(state.notes, p.noteId, (n) => ({ ...n, useCount: n.useCount + 1, uses: [...n.uses, use].slice(-MAX_NOTE_USES) })),
      };
    }

    case 'trigger.added': {
      const p = event.payload;
      const trigger = {
        id: p.triggerId,
        kind: p.kind,
        name: p.name,
        agentId: p.agentId,
        message: p.message,
        schedule: p.schedule,
        onWake: p.onWake,
        hook: null,
        paused: false,
        createdAt: at,
        activeSince: at,
        lastScheduledFor: null,
        firings: [],
      };
      return { ...state, triggers: [...state.triggers, trigger] };
    }
    case 'trigger.hook_added': {
      const p = event.payload;
      const trigger = {
        id: p.triggerId,
        kind: 'webhook' as const,
        name: p.name,
        agentId: p.agentId,
        message: p.message,
        schedule: HOOK_SCHEDULE,
        onWake: 'run' as const,
        hook: { id: p.hookId, source: p.source, members: p.members, others: p.others, hasSecret: false },
        paused: false,
        createdAt: at,
        activeSince: at,
        lastScheduledFor: null,
        firings: [],
      };
      return { ...state, triggers: [...state.triggers, trigger] };
    }
    case 'trigger.hook_edited': {
      const p = event.payload;
      return {
        ...state,
        triggers: update(state.triggers, p.triggerId, (t) => ({ ...t, name: p.name, agentId: p.agentId, message: p.message, hook: t.hook && { ...t.hook, members: p.members, others: p.others } })),
      };
    }
    case 'trigger.secret_set':
      return { ...state, triggers: update(state.triggers, event.payload.triggerId, (t) => ({ ...t, hook: t.hook && { ...t.hook, hasSecret: true } })) };
    case 'trigger.edited': {
      const p = event.payload;
      return {
        ...state,
        triggers: update(state.triggers, p.triggerId, (t) => ({ ...t, name: p.name, agentId: p.agentId, message: p.message, schedule: p.schedule, onWake: p.onWake, activeSince: at })),
      };
    }
    case 'trigger.paused': {
      const p = event.payload;
      return { ...state, triggers: update(state.triggers, p.triggerId, (t) => ({ ...t, paused: p.paused, activeSince: p.paused ? t.activeSince : at })) };
    }
    case 'trigger.removed':
      return { ...state, triggers: state.triggers.filter((t) => t.id !== event.payload.triggerId) };
    case 'trigger.fired': {
      const p = event.payload;
      const firing = { at, scheduledFor: p.scheduledFor, outcome: p.outcome, reason: p.reason, detail: p.detail, messageId: p.messageId, missed: p.missed, delivery: p.delivery };
      return {
        ...state,
        triggers: update(state.triggers, p.triggerId, (t) => {
          // A decision on a delivery that waited replaces the waiting entry.
          const waiting = p.delivery ? t.firings.findIndex((f) => f.outcome === 'waiting' && f.delivery?.id === p.delivery?.id) : -1;
          const firings = waiting >= 0 ? t.firings.map((f, i) => (i === waiting ? firing : f)) : [...t.firings, firing].slice(-MAX_FIRINGS);
          return { ...t, lastScheduledFor: p.scheduledFor ?? t.lastScheduledFor, firings };
        }),
      };
    }

    case 'question.asked': {
      const p = event.payload;
      const question = {
        id: p.questionId,
        agentId: p.agentId,
        threadId: p.threadId,
        taskId: p.taskId,
        text: p.text,
        options: p.options,
        askedAt: at,
        answer: null,
        answeredAt: null,
        answeredBy: null,
      };
      return {
        ...state,
        questions: [...state.questions, question],
        agents: update(state.agents, p.agentId, (a) => ({ ...a, status: 'waiting', statusReason: 'Asked you a question' })),
      };
    }
    case 'question.answered': {
      const p = event.payload;
      const asked = state.questions.find((q) => q.id === p.questionId);
      const questions = update(state.questions, p.questionId, (q) => ({ ...q, answer: p.answer, answeredAt: at, answeredBy: p.personId ?? null }));
      const open = questions.filter((q) => q.answer === null);
      const answered = questions.filter((q) => q.answer !== null).slice(-MAX_ANSWERED);
      const next = { ...state, questions: [...answered, ...open].sort((a, b) => a.askedAt.localeCompare(b.askedAt)) };
      if (!asked || agentHasOpenQuestion(next, asked.agentId) || agentHasOpenPermission(next, asked.agentId)) return next;
      return {
        ...next,
        agents: update(next.agents, asked.agentId, (a) =>
          a.status === 'waiting'
            ? { ...a, status: agentIsRunning(next, a.id) ? 'working' : 'idle', statusReason: null }
            : a,
        ),
      };
    }

    case 'permission.requested': {
      const p = event.payload;
      const request = {
        id: p.requestId,
        agentId: p.agentId,
        threadId: p.threadId,
        turnId: p.turnId,
        tool: p.tool,
        summary: p.summary,
        requestedAt: at,
        decision: null,
        decidedBy: null,
      };
      return {
        ...state,
        permissions: [...state.permissions, request],
        agents: update(state.agents, p.agentId, (a) => ({ ...a, status: 'waiting', statusReason: `Wants to use ${p.tool}` })),
      };
    }
    case 'permission.resolved': {
      const p = event.payload;
      const asked = state.permissions.find((r) => r.id === p.requestId);
      const decidedBy = p.by === 'node' ? ({ kind: 'node' } as const) : ({ kind: 'human', personId: p.personId ?? null } as const);
      const permissions = update(state.permissions, p.requestId, (r) => ({ ...r, decision: p.decision, decidedBy }));
      const open = permissions.filter((r) => r.decision === null);
      const closed = permissions.filter((r) => r.decision !== null).slice(-MAX_ANSWERED);
      const next = { ...state, permissions: [...closed, ...open].sort((a, b) => a.requestedAt.localeCompare(b.requestedAt)) };
      if (!asked || agentHasOpenPermission(next, asked.agentId) || agentHasOpenQuestion(next, asked.agentId)) return next;
      return {
        ...next,
        agents: update(next.agents, asked.agentId, (a) =>
          a.status === 'waiting'
            ? { ...a, status: agentIsRunning(next, a.id) ? 'working' : 'idle', statusReason: null }
            : a,
        ),
      };
    }

    default:
      event satisfies never;
      return state;
  }
}

/** The stage after `stage` in the project's line, or `shipped` after the last one. */
export function nextStage(state: ProjectState, stage: string): string {
  if (stage === BACKLOG) return state.stages[0]?.key ?? SHIPPED;
  const index = state.stages.findIndex((s) => s.key === stage);
  return state.stages[index + 1]?.key ?? SHIPPED;
}

/** The review gate is the last stage (plan 3.0). No agent staffs it. */
export function gateStage(state: ProjectState): string | null {
  return state.stages.at(-1)?.key ?? null;
}

/** Position of a stage on the line: backlog is -1, shipped is past the end. */
export function stageIndex(state: ProjectState, stage: string): number {
  if (stage === BACKLOG) return -1;
  if (stage === SHIPPED) return state.stages.length;
  return state.stages.findIndex((s) => s.key === stage);
}
