import { BACKLOG, SHIPPED, type AgentRole, type AgentStatus, type ProjectState } from '@warsha/contracts';
import { gateStage } from '@warsha/model';
import { headOf, ROLE_COLOR } from '../ui.js';

/** Depth of the one production line, in floor tiles. */
const LY = 1.2;

export interface Station {
  agentId: string;
  sx: number;
  /** Which of the four machine shapes stands here. */
  style: number;
  variant: number;
  status: AgentStatus;
}

export interface SceneBot {
  id: string;
  name: string;
  role: AgentRole;
  color: string;
  status: AgentStatus;
  head: number;
  eyes: number;
  seed: number;
  scale: number;
  lead: boolean;
  /** Where it stands when it has nothing to do, and where it stands to work. */
  hx: number;
  hy: number;
  wx: number;
  wy: number;
  aisle: number;
  sx: number | null;
}

export interface SceneCrate {
  id: string;
  key: string;
  x: number;
  kind: 'plain' | 'gate' | 'failed';
  /** An agent is working on it right now. */
  worked: boolean;
}

export interface Scene {
  name: string;
  GX: number;
  GY: number;
  ly: number;
  by: number;
  zones: { label: string; x0: number; x1: number; kind: 'stage' | 'gate' | 'shipped' | 'bench' }[];
  /** Stages nobody staffs yet: a marked spot with no machine. */
  vacant: { x: number; label: string }[];
  stations: Station[];
  bots: SceneBot[];
  crates: SceneCrate[];
  gateX: number;
  shipX: number;
  shipped: number;
  backlog: number;
  gateWaiting: boolean;
  hasLead: boolean;
}

export interface SceneLabels {
  review: string;
  shipped: string;
  bench: string;
  vacant: string;
}

/**
 * The floor as a picture of the project's state, and of nothing else: every robot is an
 * agent, every crate a task, and where each stands follows from what the node reported.
 */
export function buildScene(state: ProjectState, name: string, labels: SceneLabels): Scene {
  const gate = gateStage(state);
  const agents = state.agents.filter((a) => !a.removed);
  const lineStages = state.stages.filter((stage) => stage.key !== gate);
  const by = LY + 3;
  const aisle = LY + 1.7;
  const GY = LY + 4.2 + 0.3;

  const zones: Scene['zones'] = [];
  const vacant: Scene['vacant'] = [];
  const stations: Station[] = [];
  const bots: SceneBot[] = [];
  const entrance = new Map<string, number>();
  const stationOf = new Map<string, Station>();

  const bot = (agent: (typeof agents)[number], place: Pick<SceneBot, 'hx' | 'hy' | 'wx' | 'wy' | 'sx'>, lead = false): void => {
    const hash = headOf(agent.id + agent.name);
    bots.push({
      id: agent.id,
      name: agent.name,
      role: agent.role,
      color: ROLE_COLOR[agent.role],
      status: agent.status,
      head: lead ? 5 : headOf(agent.id),
      eyes: hash % 3,
      seed: (hash * 7.3) % 100,
      scale: lead ? 1.3 : 1,
      lead,
      aisle: lead ? place.hy : aisle,
      ...place,
    });
  };

  const lead = agents.find((a) => a.role === 'lead');
  if (lead) {
    const hy = GY / 2 - 0.2;
    bot(lead, { hx: 1.3, hy, wx: 1.3, wy: hy, sx: null }, true);
  }

  let x = 3.4;
  const bench = agents.filter((a) => a !== lead && (a.stageKey === null || !lineStages.some((s) => s.key === a.stageKey)));
  if (bench.length > 0) {
    const cols = Math.ceil(bench.length / 2);
    const x0 = x - 1.05;
    bench.forEach((agent, i) => {
      const bx = x0 + 0.3 + Math.floor(i / 2) * 0.9;
      const byy = LY + 0.6 + (i % 2) * 1.1;
      bot(agent, { hx: bx, hy: byy, wx: bx, wy: byy, sx: null });
    });
    zones.push({ label: labels.bench, x0, x1: x0 + cols * 0.9 + 0.3, kind: 'bench' });
    x += cols * 0.9 + 0.75;
  }

  lineStages.forEach((stage, index) => {
    const staff = agents.filter((a) => a !== lead && a.stageKey === stage.key);
    const x0 = x - 1.05;
    entrance.set(stage.key, x0 + 0.35);
    if (staff.length === 0) {
      vacant.push({ x: x0 + 0.2, label: labels.vacant });
      x += 1.95;
    }
    staff.forEach((agent, k) => {
      const station: Station = { agentId: agent.id, sx: x, style: index % 4, variant: k % 2, status: agent.status };
      stations.push(station);
      stationOf.set(agent.id, station);
      bot(agent, { hx: x + 0.95, hy: aisle, wx: x - 0.27, wy: LY + 2.25, sx: x });
      x += 1.95;
    });
    zones.push({ label: stage.name, x0, x1: x - 0.8, kind: 'stage' });
    x += 0.45;
  });

  const gateX = x;
  const shipX = x + 1.5;
  const GX = shipX + 2.4;
  const gateName = state.stages.find((stage) => stage.key === gate)?.name ?? labels.review;
  zones.push({ label: gateName, x0: gateX - 0.7, x1: gateX + 0.8, kind: 'gate' }, { label: labels.shipped, x0: gateX + 0.9, x1: GX - 0.25, kind: 'shipped' });

  // Crates: each task on the line, placed at its agent's station, or at the door of its
  // stage while nobody has it. Later crates queue behind earlier ones.
  const onLine = state.tasks
    .filter((task) => task.stage !== BACKLOG && task.stage !== SHIPPED)
    .map((task) => {
      const assignee = agents.find((a) => a.id === task.assigneeId);
      const station = assignee ? stationOf.get(assignee.id) : undefined;
      const atGate = task.stage === gate;
      const want = atGate ? gateX : station && assignee?.stageKey === task.stage ? station.sx : (entrance.get(task.stage) ?? 0.6);
      const working = assignee?.currentTaskId === task.id;
      const failed = task.workspace.state === 'failed' || (working && assignee?.status === 'failed');
      const kind: SceneCrate['kind'] = failed ? 'failed' : atGate ? 'gate' : 'plain';
      return { task, want, kind, worked: Boolean(working && assignee?.status === 'working' && station) };
    })
    .sort((a, b) => b.want - a.want || a.task.stageEnteredAt.localeCompare(b.task.stageEnteredAt));
  const crates: SceneCrate[] = [];
  let limit = Infinity;
  for (const entry of onLine) {
    const cx = Math.max(0.5, Math.min(entry.want, limit));
    limit = cx - 0.85;
    crates.push({ id: entry.task.id, key: entry.task.key, x: cx, kind: entry.kind, worked: entry.worked && cx === entry.want });
  }

  return {
    name,
    GX,
    GY,
    ly: LY,
    by,
    zones,
    vacant,
    stations,
    bots,
    crates,
    gateX,
    shipX,
    shipped: state.tasks.filter((task) => task.stage === SHIPPED).length,
    backlog: state.tasks.filter((task) => task.stage === BACKLOG).length,
    gateWaiting: state.tasks.some((task) => task.stage === gate),
    hasLead: Boolean(lead),
  };
}
