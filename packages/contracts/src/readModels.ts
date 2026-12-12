import { z } from 'zod';
import { AgentView, Limits, MessageView, NoteView, PermissionView, QuestionView, TaskView, ThreadView, TriggerView } from './domain.js';
import { ClientKind, DeviceName, Id, ProjectName, Stage, Timestamp, Notifications } from './events.js';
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
});
export type ClientSummary = z.infer<typeof ClientSummary>;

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
