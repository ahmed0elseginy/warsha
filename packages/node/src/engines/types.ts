import type { EngineInfo, EngineModel, EngineSignIn, PermissionMode, ThreadItem, TurnOutcome, Usage } from '@warsha/contracts';
import { lstatSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { SandboxPolicy } from '../sandbox.js';

/**
 * The part of an agent's home a turn may write. A confined turn gets a subfolder only, so it
 * can never reach what an unconfined turn reads from the rest of the home.
 */
export function workHome(home: string, confined: boolean): string {
  return confined ? join(home, 'confined') : home;
}

/**
 * Makes sure `path` is a real folder of the node's: a link or file a turn left in its place
 * is removed (never followed), and a missing folder is created.
 */
export function realDir(path: string): string {
  try {
    const found = lstatSync(path);
    if (found.isDirectory() && !found.isSymbolicLink()) return path;
    rmSync(path, { force: true });
  } catch {
    // Not there yet.
  }
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
}

/** What an engine reports while it works, in one shape for every engine (plan 3.4). */
export type EngineEvent =
  | { type: 'session'; ref: string }
  | { type: 'item'; item: ThreadItem }
  /** More words of the reply being written. Shown while it is written and never stored: the reply follows whole, as an item. */
  | { type: 'typing'; add: string };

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
  /** The engine's own effort word, or null for its default. */
  effort?: string | null;
  permissionMode: PermissionMode;
  /** A folder owned by the node for this agent's generated config. Never the user's own. */
  home: string;
  /** Who is working and on what, for engines that want to show or use it. */
  context: { agentName: string; role: string; taskKey: string | null; stageKey: string | null };
  /** Where the agent reaches the node's tools, and the token that says which agent it is. */
  tools: { url: string; token: string } | null;
  /**
   * Tool servers the owner gave this agent, by the name the engine should know each by. A
   * local one is a command the engine starts (inside the sandbox when the turn has one); a
   * remote one is an address on the node, reached with the same token as `tools`.
   */
  servers?: ExtraServer[];
  /**
   * The folder the node wrote this agent's skills into, when it has any. The agent may read it
   * without asking: the owner chose what is in it, and the turn cannot write it.
   */
  skillsDir?: string | null;
  /** Set when the node confines this turn. The adapter must start its process through it. */
  sandbox: SandboxPolicy | null;
  /** The key or token the owner saved for this engine, when there is one. Only for this turn. */
  signIn?: string | null;
  /**
   * Puts an engine's request to use a tool before the owner, as the agent's mode says, and
   * resolves with the answer. For engines that ask through their adapter rather than a tool.
   */
  ask?: (request: PermissionAsk) => Promise<{ allow: boolean; reason: string | null }>;
}

/** A request from the engine to use one tool, with what it would do. */
export interface PermissionAsk {
  /** The engine's own name for the tool, such as `bash` or `edit`. */
  tool: string;
  input: Record<string, unknown>;
}

/** `tools` are the names it offered at its last test, for engines that must name each tool they allow. */
export type ExtraServer = ({ kind: 'local'; command: string; args: string[] } | { kind: 'remote'; url: string }) & { name: string; tools: string[] };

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
  /** For an engine whose sign-in Warsha can read, keep a key for, and open. */
  signIn?: SignInSupport;
  /** The models an agent may pick, as the engine lists them now. Never throws. */
  models?(): Promise<EngineModel[]>;
  /** Effort levels for every model of this engine. */
  efforts?: string[];
}

export interface SignInSupport {
  /**
   * What a value the owner pastes is, by its look; null when it is neither. Absent for an
   * engine whose keys Warsha does not keep.
   */
  kindOf?(value: string): 'api-key' | 'token' | null;
  /** How the engine is signed in now, with the saved value when there is one. Never throws. */
  status(saved: string | null): Promise<Omit<EngineSignIn, 'saved' | 'command' | 'keys'>>;
  /** What a person runs to sign in, as an argument array. */
  login: string[];
}

export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text;
}
