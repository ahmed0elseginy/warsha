import { z } from 'zod';
import { AgentView, Limits, MessageView, NoteView, PermissionView, QuestionView, TaskView, ThreadView, TriggerView } from './domain.js';
import { ClientKind, DeviceName, Id, PersonName, ProjectName, ServiceTemplate, SkillRef, Stage, Timestamp, Notifications, ToolServerKind } from './events.js';
import { ClientScope } from './scopes.js';

export const ProjectStatus = z.enum(['initializing', 'ready', 'archived']);
export type ProjectStatus = z.infer<typeof ProjectStatus>;

export const ProjectSummary = z.object({
  id: Id,
  name: ProjectName,
  path: z.string(),
  status: ProjectStatus,
  createdAt: Timestamp,
});
export type ProjectSummary = z.infer<typeof ProjectSummary>;

export const ClientSummary = z.object({
  id: Id,
  name: DeviceName,
  scope: ClientScope,
  kind: ClientKind,
  pairedAt: Timestamp,
  lastSeenAt: Timestamp.nullable(),
  revoked: z.boolean(),
  /** The teammate it belongs to; null for the owner's own devices. */
  personId: Id.nullable(),
});
export type ClientSummary = z.infer<typeof ClientSummary>;

/** A service as clients see it: whether a key is set, never the key. */
export const ServiceSummary = z.object({
  id: Id,
  template: ServiceTemplate,
  label: z.string(),
  baseUrl: z.string(),
  createdAt: Timestamp,
  hasKey: z.boolean(),
  keySetAt: Timestamp.nullable(),
  lastUsedAt: Timestamp.nullable(),
  check: z.object({ ok: z.boolean(), detail: z.string(), at: Timestamp }).nullable(),
  grants: z.array(z.object({ projectId: Id, agentId: Id })),
});
export type ServiceSummary = z.infer<typeof ServiceSummary>;

/** A skill of the owner's, kept on this computer. Project skills are read with `skills.project`. */
export const SkillSummary = z.object({
  id: Id,
  name: z.string(),
  description: z.string(),
  body: z.string(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type SkillSummary = z.infer<typeof SkillSummary>;

/** One agent of one project given one skill. */
export const SkillGrant = z.object({ skill: SkillRef, projectId: Id, agentId: Id });
export type SkillGrant = z.infer<typeof SkillGrant>;

/** A tool server as clients see it: whether a key is set, never the key. */
export const ToolServerSummary = z.object({
  id: Id,
  kind: ToolServerKind,
  label: z.string(),
  command: z.array(z.string()),
  url: z.string().nullable(),
  hasKey: z.boolean(),
  createdAt: Timestamp,
  check: z.object({ ok: z.boolean(), detail: z.string(), tools: z.array(z.string()), at: Timestamp }).nullable(),
  grants: z.array(z.object({ projectId: Id, agentId: Id })),
});
export type ToolServerSummary = z.infer<typeof ToolServerSummary>;

/** How keys are kept on this node. Not from the event log: it is read from the store when asked. */
export const SealedInfo = z.object({ protection: z.literal('key-file'), lost: z.string().nullable() });
export type SealedInfo = z.infer<typeof SealedInfo>;

/** A teammate as the owner sees them. */
export const PersonSummary = z.object({
  id: Id,
  name: PersonName,
  role: ClientScope,
  projects: z.array(Id),
  addedAt: Timestamp,
  /** When the open invite ends, while it is unused; null once joined or ended. */
  inviteExpiresAt: Timestamp.nullable(),
  joined: z.boolean(),
  lastSeenAt: Timestamp.nullable(),
});
export type PersonSummary = z.infer<typeof PersonSummary>;

/** Read model of the `node` topic. */
export const NodeState = z.object({
  nodeId: Id,
  /** The computer's name, as its system calls it. */
  name: z.string(),
  projects: z.array(ProjectSummary),
  clients: z.array(ClientSummary),
  network: z.object({ lan: z.boolean() }),
  relay: z.object({ url: z.string().nullable() }),
  notifications: Notifications,
  services: z.array(ServiceSummary),
  skills: z.array(SkillSummary),
  toolServers: z.array(ToolServerSummary),
  skillGrants: z.array(SkillGrant),
  sealed: SealedInfo,
  /** The owner sees everyone; a teammate sees the names of the people in their projects. */
  people: z.array(PersonSummary),
  /** Who this device belongs to: null for the owner. */
  you: z.object({ personId: Id.nullable() }),
});
export type NodeState = z.infer<typeof NodeState>;

/** Read model of a `project:<id>` topic. */
export const ProjectState = z.object({
  projectId: Id,
  stages: z.array(Stage),
  agents: z.array(AgentView),
  tasks: z.array(TaskView),
  threads: z.array(ThreadView),
  /** The most recent messages, oldest first. */
  messages: z.array(MessageView),
  questions: z.array(QuestionView),
  permissions: z.array(PermissionView),
  notes: z.array(NoteView),
  triggers: z.array(TriggerView),
  nextTaskNumber: z.number().int().positive(),
  nextNoteNumber: z.number().int().positive(),
  limits: Limits,
});
export type ProjectState = z.infer<typeof ProjectState>;

export const ServiceHealth = z.object({
  service: z.string().min(1),
  state: z.enum(['ok', 'degraded', 'off']),
  /** Always given when the state is not `ok`. */
  reason: z.string().nullable(),
  since: Timestamp,
});
export type ServiceHealth = z.infer<typeof ServiceHealth>;

/** Read model of the `health` topic. It describes the running process, not the event log. */
export const HealthState = z.object({ services: z.array(ServiceHealth) });
export type HealthState = z.infer<typeof HealthState>;
