import type { EngineInfo, PermissionMode, ThreadItem, TurnOutcome, Usage } from '@warsha/contracts';
import type { SandboxPolicy } from '../sandbox.js';

/** What an engine reports while it works, in one shape for every engine (plan 3.4). */
export type EngineEvent =
  | { type: 'session'; ref: string }
  | { type: 'item'; item: ThreadItem };

export interface TurnResult {
  outcome: TurnOutcome;
  error: string | null;
  usage: Usage | null;
}

export interface TurnOptions {
  /** The folder the engine works in: the task's worktree. */
  cwd: string;
  prompt: string;
  /** Standing instructions: who the agent is and how it reports back. */
  systemPrompt: string;
  /** The engine's own id for this thread, to continue it. Null on the first turn. */
  resumeRef: string | null;
  model: string | null;
  permissionMode: PermissionMode;
  /** A folder owned by the node for this agent's generated config. Never the user's own. */
  home: string;
  /** Who is working and on what, for engines that want to show or use it. */
  context: { agentName: string; role: string; taskKey: string | null; stageKey: string | null };
  /** Where the agent reaches the node's tools, and the token that says which agent it is. */
  tools: { url: string; token: string } | null;
  /** Set when the node confines this turn. The adapter must start its process through it. */
  sandbox: SandboxPolicy | null;
}

export interface EngineTurn {
  onEvent(listener: (event: EngineEvent) => void): void;
  /** Asks the engine to stop. `done` then resolves with `interrupted`. */
  interrupt(): void;
  /** Never rejects: a crash is a `failed` result. */
  done: Promise<TurnResult>;
}

export interface Detection {
  installed: boolean;
  version: string | null;
  note: string | null;
}

/**
 * One engine. The node asks what it can do through `capabilities` and never branches on
 * which engine it is.
 */
export interface EngineAdapter {
  id: string;
  name: string;
  capabilities: EngineInfo['capabilities'];
  detect(): Promise<Detection>;
  /**
   * The engine's own files that must stay writable inside the node's sandbox (its sign-in
   * and session store). An engine without this is never wrapped by the node.
   */
  statePaths?(home: string): string[];
  /** The engine's own places a confined turn must not read, on top of the node's list. */
  hiddenPaths?(): string[];
  startTurn(options: TurnOptions): EngineTurn;
}

export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text;
}
