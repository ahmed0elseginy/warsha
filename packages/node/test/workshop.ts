import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCommand, type AgentRole, type CommandInput, type CommandResult, type CommandType, type ProjectState } from '@warsha/contracts';
import { demoAdapter } from '../src/engines/demo.js';
import type { EngineAdapter } from '../src/engines/types.js';
import { EngineRegistry } from '../src/engines/registry.js';
import type { SendPush } from '../src/network/push.js';
import { startNode, type RunningNode } from '../src/node.js';
import type { ProjectRuntime } from '../src/runtime.js';
import { onCleanup, tempDir } from './helpers.js';

/** Tests run the sources, so the scripted engine is taken from the build. */
const DEMO_SCRIPT = fileURLToPath(new URL('../dist/engines/demoScript.js', import.meta.url));

export function sh(cwd: string, ...args: string[]): string {
  return execFileSync(args[0] ?? '', args.slice(1), { cwd, encoding: 'utf8' }).trim();
}

/** A real repository with one commit on `main`. */
export function makeRepo(): string {
  const dir = tempDir();
  sh(dir, 'git', 'init', '--quiet', '--initial-branch=main');
  sh(dir, 'git', 'config', 'user.name', 'Test Owner');
  sh(dir, 'git', 'config', 'user.email', 'owner@example.test');
  writeFileSync(join(dir, 'README.md'), '# Shop\n');
  sh(dir, 'git', 'add', '.');
  sh(dir, 'git', 'commit', '--quiet', '-m', 'First commit');
  return dir;
}

export interface Workshop {
  node: RunningNode;
  projectId: string;
  projectPath: string;
  runtime: ProjectRuntime;
  state: () => ProjectState;
  /** Runs a command as an operator and returns its result; throws when it is rejected. */
  run: <K extends CommandType>(command: CommandInput<K>) => CommandResult<K>;
  /** Like `run`, but returns the rejection code instead of throwing. */
  refuse: (command: CommandInput) => string;
  addAgent: (name: string, role: AgentRole, stageKey: string | null, extra?: Record<string, unknown>) => string;
  settled: () => Promise<void>;
}

const STATIONS: [string, AgentRole, string][] = [
  ['Nahl', 'planner', 'planning'],
  ['Naml', 'backend', 'build'],
  ['Saluqi', 'tests', 'test'],
  ['Fil', 'docs', 'docs'],
];

/** A running node with the scripted engine, one project, and optionally a full line of agents. */
export async function openWorkshop(
  options: { projectPath?: string; dataDir?: string; staffed?: boolean; minuteMs?: number; sendPush?: SendPush; engines?: EngineAdapter[] } = {},
): Promise<Workshop> {
  const projectPath = options.projectPath ?? makeRepo();
  const dataDir = options.dataDir ?? tempDir();
  const node = await startNode({ dataDir, port: 0, engines: new EngineRegistry([demoAdapter({ fast: true, script: DEMO_SCRIPT }), ...(options.engines ?? [])]),
    minuteMs: options.minuteMs,
    sendPush: options.sendPush,
  });
  onCleanup(() => node.stop());
  let counter = 0;
  const operator = { id: 'test-operator', scope: 'operate' } as const;
  const send = (command: CommandInput) => {
    counter += 1;
    const parsed = withDefaults(command);
    return node.core.execute(operator, `cmd-${Date.now()}-${counter}`, parsed);
  };
  const run = <K extends CommandType>(command: CommandInput<K>): CommandResult<K> => {
    const receipt = send(command as CommandInput);
    if (receipt.status === 'rejected') throw new Error(`${command.type} was rejected: ${receipt.error.code} ${receipt.error.message}`);
    return receipt.result as CommandResult<K>;
  };
  const refuse = (command: CommandInput): string => {
    const receipt = send(command);
    return receipt.status === 'rejected' ? receipt.error.code : 'accepted';
  };

  const existing = node.core.nodeState().projects[0];
  let projectId = existing?.id ?? '';
  if (!existing) {
    projectId = run({ type: 'project.create', payload: { name: 'Shop', path: projectPath } }).projectId;
    await node.core.settled(projectId);
  }
  const runtime = node.core.runtime(projectId);
  const addAgent: Workshop['addAgent'] = (name, role, stageKey, extra = {}) =>
    run({ type: 'agent.add', payload: { projectId, agent: { name, role, engine: 'demo', stageKey, ...extra } } }).agentId;
  if (options.staffed && !existing) for (const [name, role, stage] of STATIONS) addAgent(name, role, stage);

  return {
    node,
    projectId,
    projectPath,
    runtime,
    state: () => runtime.state,
    run,
    refuse,
    addAgent,
    settled: () => node.core.settled(projectId),
  };
}

/** Fills in defaults the way the API does before a command reaches the core. */
function withDefaults(command: CommandInput) {
  const parsed = parseCommand(command);
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.command;
}
