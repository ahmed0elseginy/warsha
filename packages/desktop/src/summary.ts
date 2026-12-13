import type { ProjectState, ProjectSummary } from '@warsha/contracts';
import type { Strings } from './strings.js';

export type Dot = 'working' | 'waiting' | 'done' | '';

export interface ProjectLine {
  id: string;
  name: string;
  dot: Dot;
  detail: string;
}

/** An agent at work, listed when the owner asks to quit. */
export interface WorkingAgent {
  name: string;
  detail: string;
}

export interface TraySummary {
  projects: number;
  working: WorkingAgent[];
  /** Open questions and commands waiting for approval, across every project. */
  waiting: number;
  waitingDetail: string;
  /** The project whose questions the tray opens: the first with something waiting. */
  waitingProject: string | null;
  lines: ProjectLine[];
}

/**
 * What the tray shows, from the same state the web app reads. It decides nothing: it only
 * counts what the node reports.
 */
export function summarize(projects: readonly ProjectSummary[], states: Readonly<Record<string, ProjectState>>, t: Strings): TraySummary {
  const working: WorkingAgent[] = [];
  const waitingParts: string[] = [];
  let waiting = 0;
  let waitingProject: string | null = null;
  const lines: ProjectLine[] = [];

  for (const project of projects) {
    if (project.status === 'archived') continue;
    const state = states[project.id];
    if (!state) {
      lines.push({ id: project.id, name: project.name, dot: '', detail: '' });
      continue;
    }
    const agents = state.agents.filter((a) => !a.removed);
    const nameOf = (agentId: string): string => agents.find((a) => a.id === agentId)?.name ?? '';
    const busy = agents.filter((a) => a.status === 'working');
    for (const agent of busy) {
      const task = agent.currentTaskId ? state.tasks.find((k) => k.id === agent.currentTaskId) : undefined;
      const stage = task ? state.stages.find((s) => s.key === task.stage)?.name ?? task.stage : null;
      working.push({ name: agent.name, detail: [project.name, task?.key, stage].filter(Boolean).join(' · ') });
    }
    const questions = state.questions.filter((q) => q.answer === null);
    const permissions = state.permissions.filter((p) => p.decision === null);
    waiting += questions.length + permissions.length;
    if (questions.length + permissions.length > 0) waitingProject ??= project.id;
    for (const q of questions) waitingParts.push(t.asks(nameOf(q.agentId)));
    for (const p of permissions) waitingParts.push(t.wantsToRun(nameOf(p.agentId)));

    const held = agents.find((a) => a.hold !== null);
    let dot: Dot = '';
    let detail = t.idle;
    if (busy.length > 0) {
      dot = 'working';
      detail = t.working(busy.map((a) => a.name));
    } else if (questions.length + permissions.length > 0 || held) {
      dot = 'waiting';
      detail = held ? t.stoppedAgent(held.name, held.hold?.detail ?? '') : t.waitingForYou(questions.length + permissions.length);
    } else if (agents.length > 0) {
      dot = 'done';
    }
    lines.push({ id: project.id, name: project.name, dot, detail });
  }

  return {
    projects: lines.length,
    working,
    waiting,
    waitingDetail: [...new Set(waitingParts)].slice(0, 2).join(' · '),
    waitingProject,
    lines,
  };
}
