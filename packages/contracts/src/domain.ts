import { z } from 'zod';

const Id = z.string().min(1).max(100);
const Timestamp = z.iso.datetime();

/** Plan 3.6. Supervised is the default; a wider mode is a deliberate choice per agent. */
export const PermissionMode = z.enum(['supervised', 'accept-edits', 'auto', 'full-access']);
export type PermissionMode = z.infer<typeof PermissionMode>;

export const AgentRole = z.enum(['lead', 'planner', 'backend', 'frontend', 'tests', 'docs', 'general']);
export type AgentRole = z.infer<typeof AgentRole>;

export const Effort = z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{0,23}$/, 'An effort is one short word, such as high.');

export const Agent = z.object({
  id: Id,
  name: z.string().trim().min(1).max(40),
  role: AgentRole,
  /** An engine id from the `engines` topic, for example `claude-code`. */
  engine: Id,
  model: z.string().trim().min(1).max(200).nullable(),
  /**
   * How hard the model thinks, in the engine's own words (Claude Code's `--effort`, OpenCode's
   * `--variant`). Null is the engine's default. Older agents have none.
   */
  effort: Effort.nullable().default(null),
  permissionMode: PermissionMode,
  instructions: z.string().max(8000),
  /** The stage this agent staffs. Null for the lead, who works on no crate. */
  stageKey: z.string().nullable(),
});
export type Agent = z.infer<typeof Agent>;

export const AgentInput = Agent.omit({ id: true }).extend({
  permissionMode: PermissionMode.default('supervised'),
  model: Agent.shape.model.default(null),
  instructions: Agent.shape.instructions.default(''),
});
// Without the default: a patch that leaves out the effort must not clear it.
export const AgentPatch = Agent.omit({ id: true }).extend({ effort: Effort.nullable() }).partial();

/** One writer: the reducer in `@warsha/model`, fed by turn, question and permission events. */
export const AgentStatus = z.enum(['idle', 'working', 'waiting', 'failed', 'done']);
export type AgentStatus = z.infer<typeof AgentStatus>;

export const Party = z.discriminatedUnion('kind', [
  /** `personId` names the teammate who wrote it; absent or null is the owner. */
  z.object({ kind: z.literal('human'), personId: Id.nullable().optional() }),
  z.object({ kind: z.literal('node') }),
  z.object({ kind: z.literal('agent'), agentId: Id }),
]);
export type Party = z.infer<typeof Party>;

export const Usage = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  /** Null when the engine does not report money. */
  costUsd: z.number().nonnegative().nullable(),
});
export type Usage = z.infer<typeof Usage>;

export const TurnOutcome = z.enum(['completed', 'failed', 'interrupted']);
export type TurnOutcome = z.infer<typeof TurnOutcome>;

/** One entry in a thread's history, as the engine reported it. */
export const ThreadItem = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string() }),
  z.object({ kind: z.literal('thinking'), text: z.string() }),
  z.object({ kind: z.literal('tool_call'), callId: z.string(), tool: z.string(), input: z.string() }),
  z.object({ kind: z.literal('tool_result'), callId: z.string(), ok: z.boolean(), output: z.string() }),
  z.object({ kind: z.literal('notice'), text: z.string() }),
]);
export type ThreadItem = z.infer<typeof ThreadItem>;

/**
 * The guard rails of a project (plan stage 7). The node enforces them; a client only shows
 * and edits them.
 */
export const Limits = z.object({
  /** Tokens one agent may use in a day (UTC), input and output together. Null is no cap. */
  agentTokensPerDay: z.number().int().min(1000).max(1_000_000_000).nullable(),
  /** Tokens all agents of the project may use in a day (UTC). Null is no cap. */
  projectTokensPerDay: z.number().int().min(1000).max(1_000_000_000).nullable(),
  /** A turn that runs longer is stopped. Time spent waiting for a person does not count. */
  turnMinutes: z.number().int().min(1).max(24 * 60),
  /** After this many failed turns in a row, an agent is held until a person releases it. */
  maxFailures: z.number().int().min(1).max(20),
  /** After agents send a task back this many times, it is held for a person. */
  maxSendBacks: z.number().int().min(1).max(20),
  /** Run agents in the operating system's sandbox where this machine has one. */
  sandbox: z.boolean(),
});
export type Limits = z.infer<typeof Limits>;

export const DEFAULT_LIMITS: Limits = {
  agentTokensPerDay: null,
  projectTokensPerDay: null,
  turnMinutes: 30,
  maxFailures: 3,
  maxSendBacks: 3,
  sandbox: true,
};

/** Why the node stopped giving an agent turns. */
export const HoldReason = z.enum(['agent-tokens', 'project-tokens', 'failures']);
export type HoldReason = z.infer<typeof HoldReason>;

/** What kept a turn inside its folder. `files`: writes limited to the task's folder, secrets hidden, network open. */
export const SandboxKind = z.enum(['none', 'files']);
export type SandboxKind = z.infer<typeof SandboxKind>;

/** `backlog` and `shipped` bracket the project's own stages. */
export const BACKLOG = 'backlog';
export const SHIPPED = 'shipped';

const Body = z.string().trim().min(1).max(20_000);

/** Plan 3.9. A rule the owner wrote, or something an agent learned while working. */
export const NoteKind = z.enum(['rule', 'learned']);
export type NoteKind = z.infer<typeof NoteKind>;
export const NoteTitle = z.string().trim().min(1).max(140);
export const NoteBody = z.string().trim().max(8000);
/** What an agent did with a note, in its own words. */
export const NoteUse = z.string().trim().min(1).max(300);
/** Plan 3.7 and stage 11. Work that starts without the owner typing it. */
export const TriggerName = z.string().trim().min(1).max(140);
export const TriggerMessage = z.string().trim().min(1).max(8000);
/** Plain times, not cron: once, every day, weekdays, every week or every hour, in one time zone. */
export const Schedule = z.object({
  every: z.enum(['once', 'day', 'weekdays', 'week', 'hour']),
  /** HH:MM, in `timeZone`. For `hour`, only the minutes count. */
  at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  /** For `week`: 0 is Sunday. */
  weekday: z.number().int().min(0).max(6).nullable().default(null),
  /** For `once`: YYYY-MM-DD. */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
  /** An IANA zone such as Africa/Cairo, where the times are read. */
  timeZone: z.string().min(1).max(64),
});
export type Schedule = z.infer<typeof Schedule>;
/** What to do with a time that passed while the computer slept or Warsha was not running. */
export const OnWake = z.enum(['run', 'skip']);
export type OnWake = z.infer<typeof OnWake>;
/**
 * What happened when a trigger was due. `ran` and `late` sent the message (`late` after the
 * computer woke); `skipped` did not because the run before was still going, or a missed time
 * was set to be skipped; `blocked` did not because the agent could not work.
 */
export const FiringOutcome = z.enum(['ran', 'late', 'skipped', 'blocked', 'waiting', 'ignored', 'refused']);
export type FiringOutcome = z.infer<typeof FiringOutcome>;
/** Why it went that way, for the screen to say in the reader's language. */
export const FiringReason = z.enum([
  'by_owner', 'on_time', 'on_waking', 'still_going', 'skip_missed', 'agent_removed', 'agent_stopped',
  // Webhooks: who sent it, and what the owner or the rules decided.
  'from_member', 'from_other', 'started_by_owner', 'ignored_by_owner', 'not_allowed', 'bad_signature', 'no_secret', 'duplicate', 'paused', 'ping',
]);
export type FiringReason = z.infer<typeof FiringReason>;
const TriggerFields = z.object({ name: TriggerName, agentId: Id, message: TriggerMessage, schedule: Schedule, onWake: OnWake });
/**
 * A webhook: a service posts to the relay, which passes the call to this node. `github`
 * reads GitHub's events and who sent them; `generic` takes any JSON signed the same way.
 * Deliveries from members of the repository start work when `members` is on; others wait
 * for the owner when `others` is on. Anything else is recorded and ignored.
 */
export const HookSource = z.enum(['github', 'generic']);
export type HookSource = z.infer<typeof HookSource>;
const HookRules = z.object({ members: z.boolean(), others: z.boolean() });
const HookFields = z.object({ name: TriggerName, agentId: Id, message: TriggerMessage, source: HookSource }).extend(HookRules.shape);
/** One webhook call, as kept: what it says in a line, who sent it, and the body, cut to size. */
export const Delivery = z.object({
  id: z.string().min(1).max(200),
  /** e.g. "Issue #212 opened: Checkout fails". */
  summary: z.string().max(300),
  /** The sender's name at the service, when it says. */
  from: z.string().max(100).nullable(),
  /** The JSON as it arrived, up to 32 kB; null when refused. */
  payload: z.string().max(32_768).nullable(),
});
export type Delivery = z.infer<typeof Delivery>;
const Reason = z.string().trim().min(1).max(2000);
const TaskTitle = z.string().trim().min(1).max(140);
const TaskDescription = z.string().max(20_000);

export const projectDomainEvents = {
  'agent.added': z.object({ agent: Agent }),
  'agent.updated': z.object({ agentId: Id, patch: AgentPatch }),
  'agent.removed': z.object({ agentId: Id }),
  /** The breaker opened: the agent gets no more turns until it is released. */
  'agent.held': z.object({ agentId: Id, reason: HoldReason, detail: z.string() }),
  'agent.released': z.object({ agentId: Id, by: z.enum(['human', 'node']) }),
  'limits.set': z.object({ limits: Limits }),
  'task.held': z.object({ taskId: Id, detail: z.string() }),
  'task.released': z.object({ taskId: Id }),

  'task.created': z.object({ taskId: Id, key: z.string(), title: TaskTitle, description: TaskDescription, by: Party }),
  'task.moved': z.object({
    taskId: Id,
    from: z.string(),
    to: z.string(),
    direction: z.enum(['forward', 'back']),
    reason: z.string().nullable(),
    by: Party,
  }),
  'task.assigned': z.object({ taskId: Id, stage: z.string(), agentId: Id, threadId: Id }),
  'task.workspace_ready': z.object({
    taskId: Id,
    path: z.string(),
    /** Null when the project is not a Git repository: the task then works in the project folder. */
    branch: z.string().nullable(),
    baseBranch: z.string().nullable(),
    baseCommit: z.string().nullable(),
  }),
  'task.workspace_failed': z.object({ taskId: Id, error: z.string() }),
  'task.review_approved': z.object({ taskId: Id }),
  'task.published': z.object({
    taskId: Id,
    commit: z.string().nullable(),
    pushed: z.boolean(),
    prUrl: z.string().nullable(),
    note: z.string().nullable(),
  }),
  'task.publish_failed': z.object({ taskId: Id, error: z.string() }),
  'task.ship_requested': z.object({ taskId: Id, how: z.enum(['merge-local', 'mark', 'check-pr']) }),
  'task.ship_failed': z.object({ taskId: Id, error: z.string() }),
  'task.shipped': z.object({ taskId: Id, how: z.enum(['merged', 'marked']) }),

  'note.added': z.object({ noteId: Id, key: z.string(), kind: NoteKind, title: NoteTitle, body: NoteBody, by: Party, taskId: Id.nullable() }),
  'note.edited': z.object({ noteId: Id, title: NoteTitle, body: NoteBody, by: Party }),
  /** Agents stop getting it from their next turn. It stays in the archive and can come back. */
  'note.forgotten': z.object({ noteId: Id }),
  'note.restored': z.object({ noteId: Id }),
  'note.used': z.object({ noteId: Id, agentId: Id, taskId: Id.nullable(), how: NoteUse }),

  'trigger.added': TriggerFields.extend({ triggerId: Id, kind: z.literal('schedule') }),
  /** `hookId` is the last part of the webhook's address. Its secret lives in the sealed store. */
  'trigger.hook_added': HookFields.extend({ triggerId: Id, hookId: Id }),
  'trigger.hook_edited': HookFields.omit({ source: true }).extend({ triggerId: Id }),
  /** A new secret was made and shown once; deliveries signed with the old one are refused. */
  'trigger.secret_set': z.object({ triggerId: Id }),
  'trigger.edited': TriggerFields.extend({ triggerId: Id }),
  /** Times that pass while paused are not made up afterwards. */
  'trigger.paused': z.object({ triggerId: Id, paused: z.boolean() }),
  'trigger.removed': z.object({ triggerId: Id }),
  'trigger.fired': z.object({
    triggerId: Id,
    /** The time it was due; null when the owner chose Run now. */
    scheduledFor: Timestamp.nullable(),
    outcome: FiringOutcome,
    reason: FiringReason,
    /** Why, in words a person can read. */
    detail: z.string(),
    /** The message sent to the agent, when one was. */
    messageId: Id.nullable(),
    /** Earlier due times that were passed over, all at once, after a long sleep. */
    missed: z.number().int().nonnegative().default(0),
    /** For a webhook, the call that arrived. A later firing with the same id settles a waiting one. */
    delivery: Delivery.nullable().default(null),
  }),

  'thread.created': z.object({ threadId: Id, agentId: Id, taskId: Id.nullable() }),
  'thread.engine_ref_set': z.object({ threadId: Id, ref: z.string() }),
  'thread.item': z.object({ threadId: Id, turnId: Id, item: ThreadItem }),
  /** A person started the conversation over: the engine forgets it, and older lines are hidden (not deleted). */
  'thread.cleared': z.object({ threadId: Id }),

  'turn.started': z.object({
    turnId: Id,
    sessionId: Id,
    threadId: Id,
    agentId: Id,
    engine: Id,
    messageIds: z.array(Id),
    /** Absent in events written before stage 7, which ran without a sandbox. */
    sandbox: SandboxKind.default('none'),
  }),
  'turn.ended': z.object({
    turnId: Id,
    sessionId: Id,
    threadId: Id,
    agentId: Id,
    outcome: TurnOutcome,
    error: z.string().nullable(),
    usage: Usage.nullable(),
  }),

  'checkpoint.saved': z.object({ taskId: Id, threadId: Id, turnId: Id, ref: z.string(), commit: z.string() }),
  'checkpoint.restore_requested': z.object({ taskId: Id, ref: z.string() }),
  'checkpoint.restored': z.object({ taskId: Id, ref: z.string() }),
  'checkpoint.restore_failed': z.object({ taskId: Id, error: z.string() }),

  'message.sent': z.object({
    messageId: Id,
    from: Party,
    to: Party,
    body: Body,
    taskId: Id.nullable(),
    /** Set when the message is for an agent: the thread it will be delivered into. */
    threadId: Id.nullable(),
  }),
  'message.acked': z.object({ messageId: Id }),

  'question.asked': z.object({
    questionId: Id,
    agentId: Id,
    threadId: Id,
    taskId: Id.nullable(),
    text: Body,
    options: z.array(z.string().min(1).max(200)).max(8),
  }),
  'question.answered': z.object({ questionId: Id, answer: Body, personId: Id.nullable().optional() }),

  'permission.requested': z.object({
    requestId: Id,
    agentId: Id,
    threadId: Id,
    turnId: Id,
    tool: z.string(),
    summary: z.string(),
  }),
  'permission.resolved': z.object({
    requestId: Id,
    decision: z.enum(['allow', 'deny']),
    reason: z.string().nullable(),
    /** `node` when a rule or the end of the turn decided, `human` otherwise. */
    by: z.enum(['human', 'node']),
    /** The teammate who decided, when `by` is `human`; absent or null is the owner. */
    personId: Id.nullable().optional(),
  }),
} as const;

const ProjectRef = z.object({ projectId: Id });
const Empty = z.object({});
const operate = { target: 'project', scope: 'operate' } as const;
const answer = { target: 'project', scope: 'answer' } as const;

export const projectDomainCommands = {
  'agent.add': { ...operate, payload: ProjectRef.extend({ agent: AgentInput }), result: z.object({ agentId: Id }) },
  'agent.update': { ...operate, payload: ProjectRef.extend({ agentId: Id, patch: AgentPatch }), result: Empty },
  'agent.remove': { ...operate, payload: ProjectRef.extend({ agentId: Id }), result: Empty },
  /** Lets a held agent work again. For a token cap, the cap is lifted for the rest of the day. */
  'agent.release': { ...operate, payload: ProjectRef.extend({ agentId: Id }), result: Empty },
  'limits.set': { ...operate, payload: ProjectRef.extend({ limits: Limits }), result: Empty },
  'task.release': { ...operate, payload: ProjectRef.extend({ taskId: Id }), result: Empty },
  'task.create': {
    ...operate,
    payload: ProjectRef.extend({
      title: TaskTitle,
      description: TaskDescription.default(''),
      /** Send it to the first stage at once, instead of leaving it in the backlog. */
      start: z.boolean().default(false),
    }),
    result: z.object({ taskId: Id, key: z.string() }),
  },
  'task.start': { ...operate, payload: ProjectRef.extend({ taskId: Id }), result: Empty },
  'task.move': {
    ...operate,
    payload: ProjectRef.extend({ taskId: Id, to: z.string(), reason: Reason.nullable().default(null) }),
    result: Empty,
  },
  'task.approve': { ...operate, payload: ProjectRef.extend({ taskId: Id }), result: Empty },
  'task.sendBack': { ...operate, payload: ProjectRef.extend({ taskId: Id, to: z.string(), reason: Reason }), result: Empty },
  'task.ship': {
    ...operate,
    payload: ProjectRef.extend({ taskId: Id, how: z.enum(['merge-local', 'mark', 'check-pr']) }),
    result: Empty,
  },
  'task.restoreCheckpoint': { ...operate, payload: ProjectRef.extend({ taskId: Id, ref: z.string() }), result: Empty },
  'message.send': {
    ...operate,
    payload: ProjectRef.extend({ agentId: Id, body: Body, taskId: Id.nullable().default(null) }),
    result: z.object({ messageId: Id }),
  },
  'note.add': { ...operate, payload: ProjectRef.extend({ title: NoteTitle, body: NoteBody.default('') }), result: z.object({ noteId: Id, key: z.string() }) },
  'note.edit': { ...operate, payload: ProjectRef.extend({ noteId: Id, title: NoteTitle, body: NoteBody }), result: Empty },
  'note.forget': { ...operate, payload: ProjectRef.extend({ noteId: Id }), result: Empty },
  'note.restore': { ...operate, payload: ProjectRef.extend({ noteId: Id }), result: Empty },
  'trigger.add': { ...operate, payload: ProjectRef.extend(TriggerFields.shape), result: z.object({ triggerId: Id }) },
  'trigger.edit': { ...operate, payload: ProjectRef.extend(TriggerFields.shape).extend({ triggerId: Id }), result: Empty },
  'trigger.pause': { ...operate, payload: ProjectRef.extend({ triggerId: Id, paused: z.boolean() }), result: Empty },
  'trigger.remove': { ...operate, payload: ProjectRef.extend({ triggerId: Id }), result: Empty },
  /** Sends the message now, whatever the schedule says. Refused while the last run is going. */
  'trigger.add_hook': { ...operate, payload: ProjectRef.extend(HookFields.shape), result: z.object({ triggerId: Id }) },
  'trigger.edit_hook': { ...operate, payload: ProjectRef.extend(HookFields.omit({ source: true }).shape).extend({ triggerId: Id }), result: Empty },
  /** Start work on a delivery that waits for the owner, or ignore it. */
  'trigger.delivery': {
    ...operate,
    payload: ProjectRef.extend({ triggerId: Id, deliveryId: z.string().min(1).max(200), decision: z.enum(['start', 'ignore']) }),
    result: Empty,
  },
  'trigger.run': { ...operate, payload: ProjectRef.extend({ triggerId: Id }), result: Empty },
  'turn.interrupt': { ...operate, payload: ProjectRef.extend({ agentId: Id }), result: Empty },
  /** Starts an agent's conversation over. The owner's only, since every teammate shares it. */
  'thread.clear': { ...operate, payload: ProjectRef.extend({ threadId: Id }), result: Empty },
  'question.answer': { ...answer, payload: ProjectRef.extend({ questionId: Id, answer: Body }), result: Empty },
  'permission.resolve': {
    ...answer,
    payload: ProjectRef.extend({
      requestId: Id,
      decision: z.enum(['allow', 'deny']),
      reason: Reason.nullable().default(null),
    }),
    result: Empty,
  },
} as const;

// ---- Read model of a project ----------------------------------------------------------

export const AgentView = Agent.extend({
  status: AgentStatus,
  /** Why the agent is waiting or failed, in words a person can read. */
  statusReason: z.string().nullable(),
  currentThreadId: Id.nullable(),
  currentTaskId: Id.nullable(),
  removed: z.boolean(),
  /** Set while the breaker keeps this agent from working. */
  hold: z.object({ reason: HoldReason, detail: z.string(), at: Timestamp }).nullable(),
  /** Failed turns in a row. A completed turn or a release sets it back to 0. */
  failures: z.number().int().nonnegative(),
  /** Tokens used on `day` (UTC, YYYY-MM-DD), the last day this agent finished a turn. */
  spent: z.object({ day: z.string(), tokens: z.number().int().nonnegative() }),
  /** The day (UTC) for which a person lifted the token caps for this agent. */
  capLiftedDay: z.string().nullable(),
});
export type AgentView = z.infer<typeof AgentView>;

export const TaskView = z.object({
  id: Id,
  key: z.string(),
  title: z.string(),
  description: z.string(),
  stage: z.string(),
  stageEnteredAt: Timestamp,
  /** Set while the task sits at a stage it was returned to. */
  sentBack: z.object({ from: z.string(), reason: z.string() }).nullable(),
  assigneeId: Id.nullable(),
  /** Times agents sent it back since a person last touched it. */
  sendBacks: z.number().int().nonnegative(),
  /** Set while the breaker keeps the task off the line, for a person to look at. */
  hold: z.object({ detail: z.string(), at: Timestamp }).nullable(),
  workspace: z.object({
    state: z.enum(['none', 'preparing', 'ready', 'failed']),
    path: z.string().nullable(),
    branch: z.string().nullable(),
    baseBranch: z.string().nullable(),
    baseCommit: z.string().nullable(),
    error: z.string().nullable(),
  }),
  publish: z.object({
    state: z.enum(['none', 'publishing', 'published', 'failed']),
    pushed: z.boolean(),
    prUrl: z.string().nullable(),
    note: z.string().nullable(),
    error: z.string().nullable(),
  }),
  checkpoints: z.array(z.object({ ref: z.string(), commit: z.string(), turnId: Id, at: Timestamp })),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type TaskView = z.infer<typeof TaskView>;

export const ThreadView = z.object({
  id: Id,
  agentId: Id,
  taskId: Id.nullable(),
  engineRef: z.string().nullable(),
  /** The turn in progress, if any. */
  runningTurnId: Id.nullable(),
  turns: z.number().int().nonnegative(),
  lastOutcome: TurnOutcome.nullable(),
  lastError: z.string().nullable(),
  usage: Usage,
  /** How the last turn of this thread was confined. */
  sandbox: SandboxKind,
  /** Lines and messages up to this event are from before the conversation was started over. 0 when never. */
  clearedSeq: z.number().int().nonnegative().default(0),
});
export type ThreadView = z.infer<typeof ThreadView>;

export const MessageView = z.object({
  id: Id,
  seq: z.number().int(),
  from: Party,
  to: Party,
  body: z.string(),
  taskId: Id.nullable(),
  threadId: Id.nullable(),
  at: Timestamp,
  /** The turn that carried it to the agent, once it has been delivered. */
  deliveredInTurn: Id.nullable(),
  acked: z.boolean(),
});
export type MessageView = z.infer<typeof MessageView>;

export const NoteView = z.object({
  id: Id,
  /** N-1, N-2 and so on, in the order notes were written. */
  key: z.string(),
  kind: NoteKind,
  title: z.string(),
  body: z.string(),
  by: Party,
  /** The task it was learned on. */
  taskId: Id.nullable(),
  createdAt: Timestamp,
  editedAt: Timestamp.nullable(),
  forgotten: z.boolean(),
  /** Times agents said they used it. */
  useCount: z.number().int().nonnegative(),
  /** The most recent of those uses, oldest first. */
  uses: z.array(z.object({ agentId: Id, taskId: Id.nullable(), how: z.string(), at: Timestamp })),
});
export type NoteView = z.infer<typeof NoteView>;

export const FiringView = z.object({
  at: Timestamp,
  scheduledFor: Timestamp.nullable(),
  outcome: FiringOutcome,
  reason: FiringReason,
  detail: z.string(),
  messageId: Id.nullable(),
  missed: z.number().int().nonnegative(),
  delivery: Delivery.nullable(),
});
export type FiringView = z.infer<typeof FiringView>;

export const HookView = HookRules.extend({ id: Id, source: HookSource, hasSecret: z.boolean() });
export type HookView = z.infer<typeof HookView>;

export const TriggerView = TriggerFields.extend({
  id: Id,
  kind: z.enum(['schedule', 'webhook']),
  /** A placeholder for a webhook, which has no times; read `hook` instead. */
  schedule: Schedule,
  hook: HookView.nullable(),
  paused: z.boolean(),
  createdAt: Timestamp,
  /** Due times are counted from here: when it was added, edited or last un-paused. */
  activeSince: Timestamp,
  /** The last due time it fired for, whatever the outcome. */
  lastScheduledFor: Timestamp.nullable(),
  /** The most recent firings, oldest first. */
  firings: z.array(FiringView),
});
export type TriggerView = z.infer<typeof TriggerView>;

export const QuestionView = z.object({
  id: Id,
  agentId: Id,
  threadId: Id,
  taskId: Id.nullable(),
  text: z.string(),
  options: z.array(z.string()),
  askedAt: Timestamp,
  answer: z.string().nullable(),
  answeredAt: Timestamp.nullable(),
  /** The teammate who answered; null is the owner. */
  answeredBy: Id.nullable(),
});
export type QuestionView = z.infer<typeof QuestionView>;

export const PermissionView = z.object({
  id: Id,
  agentId: Id,
  threadId: Id,
  turnId: Id,
  tool: z.string(),
  summary: z.string(),
  requestedAt: Timestamp,
  decision: z.enum(['allow', 'deny']).nullable(),
  /** Who decided: the owner (null), a teammate, or the node itself. */
  decidedBy: z.union([z.object({ kind: z.literal('human'), personId: Id.nullable() }), z.object({ kind: z.literal('node') })]).nullable(),
});
export type PermissionView = z.infer<typeof PermissionView>;

// ---- Engines and queries --------------------------------------------------------------

/**
 * How an engine is signed in on this computer, as the engine itself reports it. It is read from
 * the engine's own files, so "signed in" means a sign-in is there, not that it still works.
 */
export const EngineSignIn = z.object({
  state: z.enum(['signed-in', 'signed-out', 'unknown']),
  /** How: the person's subscription, a Console account, an API key or a long-lived token. */
  method: z.enum(['subscription', 'console', 'api-key', 'token', 'other']).nullable(),
  /** What Warsha keeps sealed for it, if anything. The value itself never leaves the node. */
  saved: z.enum(['api-key', 'token']).nullable(),
  /** When the engine's own sign-in runs out, when it says. */
  expiresAt: Timestamp.nullable(),
  /** The command a person runs to sign in, shown where Warsha cannot open it. */
  command: z.string(),
  /** Whether Warsha can keep a key or token for this engine. */
  keys: z.boolean(),
  /** For an engine with many providers: those it holds a sign-in for, by name. */
  providers: z.array(z.string()).optional(),
});
export type EngineSignIn = z.infer<typeof EngineSignIn>;

export const EngineModel = z.object({
  /** What the engine is given, for example `opencode/big-pickle` or `opus`. */
  id: z.string(),
  name: z.string(),
  /** The provider's name, to group by. Null for an engine with one provider. */
  provider: z.string().nullable(),
  /** No cost per token, as the engine reports it. */
  free: z.boolean(),
  /** Tokens it can read at once. Null when not reported. */
  context: z.number().int().nullable(),
  /** False when the engine says it cannot call tools, so an agent could not work with it. */
  tools: z.boolean(),
  /** Effort levels this model takes. Empty when it takes none. */
  efforts: z.array(z.string()),
});
export type EngineModel = z.infer<typeof EngineModel>;

export const EngineInfo = z.object({
  id: Id,
  name: z.string(),
  installed: z.boolean(),
  version: z.string().nullable(),
  /** Shown to the person as is, for example why it is not usable. */
  note: z.string().nullable(),
  /** Absent for an engine Warsha cannot ask, or cannot sign in for the person. */
  signIn: EngineSignIn.optional(),
  /** Models an agent may pick, as the engine lists them. Absent when it does not say. */
  models: z.array(EngineModel).optional(),
  /** Effort levels that hold for every model of this engine. A model's own list wins. */
  efforts: z.array(z.string()).optional(),
  capabilities: z.object({
    resume: z.boolean(),
    usage: z.boolean(),
    /** Can ask the human before a tool runs. Without it, Supervised means read-only. */
    permissionRequests: z.boolean(),
    sandbox: z.boolean(),
    tools: z.boolean(),
  }),
});
export type EngineInfo = z.infer<typeof EngineInfo>;

/** Read model of the `engines` topic. Like health, it describes this machine, not the log. */
export const EnginesState = z.object({
  engines: z.array(EngineInfo),
  /** What this machine can confine an agent with. */
  sandbox: z.object({
    available: z.boolean(),
    /** The tool, for example `bubblewrap`. Null when there is none. */
    tool: z.string().nullable(),
    /** Why there is none, or what it does and does not cover. Shown as is. */
    note: z.string(),
  }),
});
export type EnginesState = z.infer<typeof EnginesState>;

export const DiffFile = z.object({
  path: z.string(),
  status: z.enum(['added', 'modified', 'deleted', 'renamed']),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
});
export type DiffFile = z.infer<typeof DiffFile>;

export const ThreadItemRecord = z.object({ seq: z.number().int(), turnId: Id, at: Timestamp, item: ThreadItem });
export type ThreadItemRecord = z.infer<typeof ThreadItemRecord>;

/** One-off reads that are too large or too rarely needed to live in a subscription. */
export const queryDefs = {
  'task.diff': {
    scope: 'view',
    payload: z.object({
      projectId: Id,
      taskId: Id,
      /** Omitted for the whole task against its base; given for one turn's change. */
      turnId: Id.optional(),
    }),
    result: z.object({
      available: z.boolean(),
      /** Why there is no diff, when `available` is false. */
      note: z.string().nullable(),
      files: z.array(DiffFile),
      patch: z.string(),
      truncated: z.boolean(),
    }),
  },
  'task.preview': {
    scope: 'view',
    payload: z.object({ projectId: Id, taskId: Id }),
    result: z.object({
      available: z.boolean(),
      /** Why there is nothing to show, when `available` is false. */
      note: z.string().nullable(),
      /** A link on this node that serves the task's folder for a while. */
      url: z.string().nullable(),
      /** The pages in the folder, relative to it, the first one opened by default. */
      pages: z.array(z.string()),
      expiresAt: Timestamp.nullable(),
    }),
  },
  /** How phones on the same network reach this node, when that is turned on. */
  /** The relay link: whether paired devices can reach this node from anywhere now. */
  'relay.status': {
    scope: 'view',
    payload: z.object({}),
    result: z.object({
      url: z.string().nullable(),
      state: z.enum(['off', 'connecting', 'connected', 'refused']),
      reason: z.string().nullable(),
      /** The node's identity key, which a pairing link through the relay carries. */
      nodeKey: z.string(),
      /** Whether the node has a secret for the relay. The secret itself is never sent. */
      hasSecret: z.boolean(),
      /** The name the relay knows this node by while connected: part of its webhook addresses. */
      route: z.string().nullable().default(null),
    }),
  },
  'node.network': {
    scope: 'view',
    payload: z.object({}),
    result: z.object({
      lan: z.boolean(),
      /** Listening now. False while it starts, or when it could not. */
      running: z.boolean(),
      port: z.number().int().nullable(),
      addresses: z.array(z.string()),
      /** The node's own certificate authority, which a phone installs once. */
      caName: z.string().nullable(),
      caFingerprint: z.string().nullable(),
      problem: z.string().nullable(),
    }),
  },
  /** Ports open on the node's computer, for previews of dev servers. */
  'ports.list': {
    scope: 'view',
    payload: z.object({}),
    result: z.object({
      ports: z.array(
        z.object({
          port: z.number().int(),
          process: z.string().nullable(),
          /** Databases, browsers and coding engines are listed and never forwarded. */
          blocked: z.enum(['database', 'control', 'debugger']).nullable(),
          forwarded: z.boolean(),
        }),
      ),
    }),
  },
  /** A one-time link that opens a forwarded port on a phone. Needs network access on, and
   *  Operate: what a dev server serves can act on the computer it runs on. */
  'ports.open': {
    scope: 'operate',
    payload: z.object({ port: z.number().int().min(1024).max(65535), host: z.string().max(64) }),
    result: z.object({ url: z.string(), expiresAt: Timestamp }),
  },
  /** The browsers agents have open, and which installed browser they use, if any. */
  'browser.list': {
    scope: 'view',
    payload: z.object({}),
    result: z.object({
      available: z.string().nullable(),
      browsers: z.array(z.object({ projectId: z.string(), agentId: z.string(), agentName: z.string().nullable(), agentRole: AgentRole.nullable(), url: z.string(), title: z.string(), startedAt: z.string() })),
    }),
  },
  /** The person clicks, scrolls or types in an agent's browser, alongside the agent. */
  'browser.input': {
    scope: 'operate',
    payload: z.object({ projectId: z.string().max(100), agentId: z.string().max(100), input: z.unknown() }),
    result: z.object({}),
  },
  'browser.close': {
    scope: 'operate',
    payload: z.object({ projectId: z.string().max(100), agentId: z.string().max(100) }),
    result: z.object({}),
  },
  /** A one-time link that opens a forwarded port through the relay, for this device. */
  'ports.openRemote': {
    scope: 'operate',
    payload: z.object({ port: z.number().int().min(1024).max(65535) }),
    result: z.object({ url: z.string(), expiresAt: Timestamp }),
  },
  /** A link anyone holding it can open until it expires: for someone without a paired device. */
  'shares.create': {
    scope: 'operate',
    payload: z.object({ port: z.number().int().min(1024).max(65535), minutes: z.union([z.literal(15), z.literal(60), z.literal(240), z.literal(1440)]) }),
    result: z.object({ id: z.string(), url: z.string(), expiresAt: Timestamp }),
  },
  'shares.list': {
    scope: 'operate',
    payload: z.object({}),
    result: z.object({
      shares: z.array(z.object({ id: z.string(), port: z.number().int(), url: z.string().nullable(), expiresAt: Timestamp, opens: z.number().int() })),
    }),
  },
  'shares.revoke': {
    scope: 'operate',
    payload: z.object({ id: z.string().max(64) }),
    result: z.object({}),
  },
  'ports.close': {
    scope: 'operate',
    payload: z.object({ port: z.number().int().min(1).max(65535) }),
    result: z.object({}),
  },
  'push.config': {
    scope: 'view',
    payload: z.object({}),
    result: z.object({
      /** The node's VAPID key, for the browser's push subscription. */
      publicKey: z.string(),
      /** Whether the asking device has a subscription. */
      subscribed: z.boolean(),
    }),
  },
  /**
   * Calls a service with a key to see that it works: a saved one, or one typed into the form
   * and not kept. Testing a saved service records the result.
   */
  'service.test': {
    scope: 'operate',
    payload: z.union([
      z.object({ serviceId: Id }),
      z.object({ template: z.enum(['github', 'linear', 'custom']), baseUrl: z.string().trim().min(1).max(512), key: z.string().trim().min(8).max(4096) }),
    ]),
    result: z.object({ ok: z.boolean(), detail: z.string() }),
  },
  /**
   * Starts a tool server, or calls a remote one, and lists the tools it offers: a saved one, or
   * one from the form, not kept. A local one runs in a sandbox when this computer has one.
   */
  'toolserver.test': {
    scope: 'operate',
    payload: z.union([
      z.object({ serverId: Id }),
      z.object({
        kind: z.enum(['local', 'remote']),
        command: z.string().trim().max(4096).default(''),
        url: z.string().trim().max(512).default(''),
        key: z.string().trim().min(8).max(4096).optional(),
      }),
    ]),
    result: z.object({ ok: z.boolean(), detail: z.string(), tools: z.array(z.string()), sandboxed: z.boolean() }),
  },
  /**
   * Makes a new secret for a webhook, seals it, and returns it this once. A query and not a
   * command, so the secret is never kept in a command's saved result.
   */
  'trigger.secret': { scope: 'operate', payload: z.object({ projectId: Id, triggerId: Id }), result: z.object({ secret: z.string() }) },
  /** Notes of a project whose words match, best first. Forgotten notes are not searched. */
  'memory.search': {
    scope: 'view',
    payload: z.object({ projectId: Id, query: z.string().trim().min(1).max(200) }),
    result: z.object({ noteIds: z.array(Id) }),
  },
  /** Every note of a project as one markdown file, forgotten ones in their own section. */
  'memory.export': {
    scope: 'view',
    payload: z.object({ projectId: Id }),
    result: z.object({ fileName: z.string(), markdown: z.string() }),
  },
  /** The files of the project folder, or of one task's copy. Read only (stage 14). */
  'files.list': {
    scope: 'view',
    payload: z.object({ projectId: Id, taskId: Id.nullable().default(null) }),
    result: z.object({
      available: z.boolean(),
      note: z.string().nullable(),
      /** What the place is called: the project's branch, or the task's key. */
      label: z.string(),
      files: z.array(z.object({ path: z.string(), hidden: z.boolean() })),
      truncated: z.boolean(),
    }),
  },
  'files.read': {
    scope: 'view',
    payload: z.object({ projectId: Id, taskId: Id.nullable().default(null), path: z.string().min(1).max(4096) }),
    result: z.object({
      available: z.boolean(),
      note: z.string().nullable(),
      text: z.string(),
      size: z.number().int().nonnegative(),
      truncated: z.boolean(),
    }),
  },
  /** The skills in a project's `.warsha/skills` folder, as its folder has them now. */
  'skills.project': {
    scope: 'view',
    payload: z.object({ projectId: Id }),
    result: z.object({
      skills: z.array(
        z.object({
          folder: z.string(),
          name: z.string(),
          description: z.string(),
          body: z.string(),
          truncated: z.boolean(),
        }),
      ),
      /** Why some folders were passed over, such as a link or a missing SKILL.md. */
      problems: z.array(z.string()),
    }),
  },
  'thread.items': {
    scope: 'view',
    payload: z.object({ projectId: Id, threadId: Id, limit: z.number().int().min(1).max(1000).default(300) }),
    result: z.object({ items: z.array(ThreadItemRecord) }),
  },
} as const;

export type QueryType = keyof typeof queryDefs;
export type QueryPayload<K extends QueryType> = z.input<(typeof queryDefs)[K]['payload']>;
export type QueryResult<K extends QueryType> = z.infer<(typeof queryDefs)[K]['result']>;
