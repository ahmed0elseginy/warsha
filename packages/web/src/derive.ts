import { BACKLOG, SHIPPED, type AgentView, type EnginesState, type ProjectState, type TaskView, type Usage } from '@warsha/contracts';
import { gateStage } from '@warsha/model';
import type { TFunction } from 'i18next';

export const liveAgents = (state: ProjectState): AgentView[] => state.agents.filter((a) => !a.removed);
export const openQuestions = (state: ProjectState) => state.questions.filter((q) => q.answer === null);
export const openPermissions = (state: ProjectState) => state.permissions.filter((p) => p.decision === null);

export function gateTasks(state: ProjectState): TaskView[] {
  const gate = gateStage(state);
  return state.tasks.filter((task) => task.stage === gate);
}

export function stageName(state: ProjectState, key: string, t: TFunction): string {
  if (key === BACKLOG) return t('stage.backlog');
  if (key === SHIPPED) return t('stage.shipped');
  return state.stages.find((stage) => stage.key === key)?.name ?? key;
}

/** One line on what an agent is doing, from its status as the node reports it. */
export function doingNow(agent: AgentView, state: ProjectState, t: TFunction): string {
  const task = state.tasks.find((x) => x.id === agent.currentTaskId);
  if (agent.status === 'failed') return agent.statusReason ?? t('status.failed');
  // The node's reason for waiting is fixed English text, so the app says it in its own words.
  if (agent.status === 'waiting') return t('status.waiting');
  if (agent.status === 'working') return task ? t('doing.working_on', { task: task.key }) : t('doing.working');
  if (agent.status === 'done') return task ? t('doing.finished', { task: task.key }) : t('doing.finished_turn');
  return t('doing.idle');
}

export function usageOf(state: ProjectState, agentId: string): Usage {
  const total: Usage = { inputTokens: 0, outputTokens: 0, costUsd: null };
  for (const thread of state.threads) {
    if (thread.agentId !== agentId) continue;
    total.inputTokens += thread.usage.inputTokens;
    total.outputTokens += thread.usage.outputTokens;
    if (thread.usage.costUsd !== null) total.costUsd = (total.costUsd ?? 0) + thread.usage.costUsd;
  }
  return total;
}

/** Names from Arabic heritage, one per role first, then spares. */
export const ROLE_NAMES: Record<string, string> = { lead: 'Uqab', planner: 'Nahl', backend: 'Naml', frontend: 'Ankabut', tests: 'Saluqi', docs: 'Fil', general: 'Hudhud' };
const SPARE_NAMES = ['Qata', 'Qunfudh', 'Naqa', 'Buma', 'Thalab', 'Dhib', 'Hut', 'Baz', 'Ghurab', 'Hirba', 'Dabb', 'Yarbu', 'Wabr', 'Zarafa', 'Dulfin', 'Sulhufa', 'Farasha', 'Yamam', 'Bulbul', 'Laqlaq', 'Tawus', 'Hajal', 'Sinjab', 'Hisan'];

export function suggestName(role: string, taken: string[]): string {
  const used = new Set(taken.map((name) => name.toLowerCase()));
  const first = ROLE_NAMES[role];
  if (first && !used.has(first.toLowerCase())) return first;
  return SPARE_NAMES.find((name) => !used.has(name.toLowerCase())) ?? `Agent ${taken.length + 1}`;
}

export const heldAgents = (state: ProjectState): AgentView[] => liveAgents(state).filter((a) => a.hold !== null);
export const heldTasks = (state: ProjectState): TaskView[] => state.tasks.filter((t) => t.hold !== null);

/** Whether an agent works at the station. A task sent where none does waits there for the owner. */
export const staffed = (state: ProjectState, stage: string): boolean => liveAgents(state).some((a) => a.stageKey === stage);

/** Tasks waiting at a station where no agent works, so nothing will happen until the owner acts. */
export function strandedTasks(state: ProjectState): TaskView[] {
  const gate = gateStage(state);
  return state.tasks.filter((t) => t.stage !== BACKLOG && t.stage !== SHIPPED && t.stage !== gate && t.hold === null && t.assigneeId === null && !staffed(state, t.stage));
}

/** Everything that waits for a person, as one number for badges. */
export function waitingCount(state: ProjectState, withGate = true): number {
  return (
    openQuestions(state).length +
    openPermissions(state).length +
    heldAgents(state).length +
    heldTasks(state).length +
    strandedTasks(state).length +
    (withGate ? gateTasks(state).length : 0)
  );
}

/** Today in UTC, the day the node counts token caps by. */
export const today = (): string => new Date().toISOString().slice(0, 10);

export function tokensToday(agent: AgentView): number {
  return agent.spent.day === today() ? agent.spent.tokens : 0;
}

/** Why an agent is held, in the person's language. The node's own text is English. */
export function holdText(agent: AgentView, state: ProjectState, t: TFunction): string {
  if (!agent.hold) return '';
  if (agent.hold.reason === 'failures') return t('hold.failures', { name: agent.name, count: agent.failures });
  if (agent.hold.reason === 'agent-tokens') {
    return t('hold.agent_tokens', { name: agent.name, spent: tokensToday(agent).toLocaleString(), cap: (state.limits.agentTokensPerDay ?? 0).toLocaleString() });
  }
  const spent = liveAgents(state).reduce((sum, a) => sum + tokensToday(a), 0);
  return t('hold.project_tokens', { spent: spent.toLocaleString(), cap: (state.limits.projectTokensPerDay ?? 0).toLocaleString() });
}

/**
 * Whether the agent's next turn will be confined, and if not, why. It mirrors the node's
 * rule; the node decides, and each thread records what it actually did.
 */
export function confinement(
  agent: AgentView,
  state: ProjectState,
  engines: EnginesState | null,
): { confined: boolean; why: 'off' | 'machine' | 'engine' | null } {
  if (!state.limits.sandbox) return { confined: false, why: 'off' };
  if (!engines?.sandbox.available) return { confined: false, why: 'machine' };
  const engine = engines.engines.find((e) => e.id === agent.engine);
  if (!engine?.capabilities.sandbox) return { confined: false, why: 'engine' };
  return { confined: true, why: null };
}
