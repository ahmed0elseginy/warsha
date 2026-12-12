import { BACKLOG, SHIPPED, type AgentView, type ProjectState, type TaskView, type Usage } from '@warsha/contracts';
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
