import { existsSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PermissionMode } from '@warsha/contracts';
import { TOOL_DEFINITIONS } from '../runtime.js';
import { runLineProcess, versionOf } from './process.js';
import { clip, realDir, workHome, type EngineAdapter, type EngineEvent, type ExtraServer, type TurnOptions, type TurnResult } from './types.js';

/** The version this adapter was written and run against. */
const TESTED_MAJOR_MINOR = '1.18';
const TOKEN_ENV = 'WARSHA_AGENT_TOKEN';

/**
 * `opencode run` cannot stop to ask a person: a tool set to "ask" is refused. So the modes
 * take tools away instead. A tool set to "deny" is not offered to the model at all. Every
 * mode but Full access refuses everything first and then names what it allows, so a tool a
 * newer OpenCode adds is refused until it is named here. Supervised can read and nothing
 * else, as with Codex.
 */
const READ_TOOLS = ['read', 'glob', 'grep', 'list', 'todoread', 'todowrite'];
const RUN_TOOLS = ['bash', 'webfetch', 'websearch', 'codesearch', 'task'];
/** The node's own tools, as OpenCode names a tool of the MCP server "warsha". Named one by one, not by pattern. */
const WARSHA_TOOLS = TOOL_DEFINITIONS.map((tool) => `warsha_${tool.name}`).filter((name) => name !== 'warsha_approve');

const allow = (names: string[]): Record<string, string> => Object.fromEntries(names.map((name) => [name, 'allow']));

export function openCodePermissions(mode: PermissionMode, servers: ExtraServer[] = [], skillsDir: string | null = null): Record<string, string | Record<string, string>> {
  if (mode === 'full-access') return { '*': 'allow' };
  const names = [...READ_TOOLS, ...WARSHA_TOOLS];
  if (mode !== 'supervised') names.push('edit');
  // OpenCode cannot ask the owner first, so the tools of the owner's servers are allowed only
  // where commands are, each by name, as their last test listed them.
  if (mode === 'auto') names.push(...RUN_TOOLS, ...servers.flatMap((s) => s.tools.map((tool) => `${s.name}_${tool}`)));
  // Outside the task's folder, only the agent's skills may be read.
  return { '*': 'deny', ...allow(names), external_directory: skillsDir ? { '*': 'deny', [`${skillsDir}/**`]: 'allow' } : 'deny' };
}

interface Part {
  type?: string;
  text?: string;
  tool?: string;
  callID?: string;
  reason?: string;
  cost?: number;
  tokens?: { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } };
  state?: { status?: string; input?: unknown; output?: string; error?: string };
}

/**
 * Reads the lines of one `opencode run --format json` turn. OpenCode prints no closing line:
 * a turn ends with a `step_finish` whose reason is not `tool-calls`, and the tokens of every
 * step add up. So the reader keeps a running total, and the session id is sent once.
 */
export function openCodeReader(): (raw: unknown, emit: (event: EngineEvent) => void) => TurnResult | void {
  let session: string | null = null;
  let input = 0;
  let output = 0;
  let cost = 0;
  return (raw, emit) => {
    const line = raw as Record<string, unknown>;
    if (session === null && typeof line.sessionID === 'string') {
      session = line.sessionID;
      emit({ type: 'session', ref: session });
    }
    const part = (line.part ?? {}) as Part;
    switch (line.type) {
      case 'text':
        if (part.text) emit({ type: 'item', item: { kind: 'text', text: part.text } });
        return;
      case 'reasoning':
        if (part.text) emit({ type: 'item', item: { kind: 'thinking', text: clip(part.text, 4000) } });
        return;
      case 'tool_use': {
        // OpenCode reports a tool once, when it has finished, so the call and its result go out together.
        const callId = part.callID ?? '';
        const state = part.state ?? {};
        emit({ type: 'item', item: { kind: 'tool_call', callId, tool: part.tool ?? 'tool', input: clip(JSON.stringify(state.input ?? {}), 2000) } });
        const failed = state.status === 'error';
        emit({ type: 'item', item: { kind: 'tool_result', callId, ok: !failed, output: clip((failed ? state.error : state.output) ?? '', 4000) } });
        return;
      }
      case 'step_finish': {
        const tokens = part.tokens ?? {};
        input += (tokens.input ?? 0) + (tokens.cache?.read ?? 0) + (tokens.cache?.write ?? 0);
        output += (tokens.output ?? 0) + (tokens.reasoning ?? 0);
        if (typeof part.cost === 'number') cost += part.cost;
        if (part.reason === 'tool-calls') return;
        return { outcome: 'completed', error: null, usage: { inputTokens: input, outputTokens: output, costUsd: cost } };
      }
      case 'error': {
        const error = line.error as { name?: string; data?: { message?: string } } | undefined;
        const message = error?.data?.message ?? error?.name ?? 'OpenCode reported an error.';
        return { outcome: 'failed', error: message, usage: input + output > 0 ? { inputTokens: input, outputTokens: output, costUsd: cost } : null };
      }
    }
  };
}

/** The command line for one turn, as an argument array. Exported so tests can read it. */
export function openCodeArgs(options: TurnOptions): string[] {
  // OpenCode takes its folder from PWD, not from the folder it was started in, so it is named.
  const args = ['run', '--format', 'json', '--thinking', '--dir', options.cwd];
  if (options.model) args.push('--model', options.model);
  if (options.resumeRef) args.push('--session', options.resumeRef);
  // No message argument: the prompt goes in on stdin, so it never shows in a process list.
  return args;
}

/**
 * The config for one turn, passed in OPENCODE_CONFIG_CONTENT, so the person's own
 * opencode.json is never edited. The token stays in the environment: OpenCode fills in
 * `{env:...}` itself.
 */
export function openCodeConfig(options: TurnOptions, instructionsFile: string): Record<string, unknown> {
  const config: Record<string, unknown> = {
    autoupdate: false,
    share: 'disabled',
    instructions: [instructionsFile],
    permission: openCodePermissions(options.permissionMode, options.servers, options.skillsDir ?? null),
  };
  if (options.tools) {
    config.mcp = {
      ...Object.fromEntries(
        (options.servers ?? []).map((s) => [
          s.name,
          s.kind === 'local'
            ? { type: 'local', command: [s.command, ...s.args], enabled: true }
            : { type: 'remote', url: s.url, headers: { Authorization: `Bearer {env:${TOKEN_ENV}}` }, enabled: true },
        ]),
      ),
      warsha: {
        type: 'remote',
        url: options.tools.url,
        headers: { Authorization: `Bearer {env:${TOKEN_ENV}}` },
        enabled: true,
      },
    };
  }
  return config;
}

function emptyDir(path: string): string {
  rmSync(path, { force: true, recursive: true });
  return realDir(path);
}

/** Where the person's own OpenCode keeps its sign-in and settings. */
const dataHome = (): string => process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share');
const configHome = (): string => process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config');
const authOf = (): string => join(dataHome(), 'opencode', 'auth.json');

/**
 * Folders of the agent's own for OpenCode's data, settings, cache and state, with only the
 * person's sign-in linked in. The person's sessions, plugins and settings stay out of reach,
 * as with Claude Code. Linux only, like the Claude Code folder; elsewhere OpenCode runs with
 * the person's folders.
 */
function agentDirs(home: string, confined: boolean): Record<string, string> {
  if (process.platform !== 'linux') return {};
  const base = realDir(join(realDir(workHome(home, confined)), 'opencode'));
  const dirs = {
    XDG_DATA_HOME: realDir(join(base, 'data')),
    // Emptied before every turn: a settings file or plugin a turn left there must not shape the next one.
    XDG_CONFIG_HOME: emptyDir(join(base, 'config')),
    XDG_CACHE_HOME: realDir(join(base, 'cache')),
    XDG_STATE_HOME: realDir(join(base, 'state')),
  };
  const link = join(realDir(join(dirs.XDG_DATA_HOME, 'opencode')), 'auth.json');
  const points = (() => {
    try {
      return readlinkSync(link);
    } catch {
      return null;
    }
  })();
  if (points !== authOf()) {
    rmSync(link, { force: true, recursive: true });
    if (existsSync(authOf())) symlinkSync(authOf(), link);
  }
  return dirs;
}

export function openCodeAdapter(command = 'opencode'): EngineAdapter {
  return {
    id: 'opencode',
    name: 'OpenCode',
    capabilities: { resume: true, usage: true, permissionRequests: false, sandbox: true, tools: true },
    // The sign-in file is shared with the person, so a key refreshed in a turn stays good outside it.
    statePaths: () => (existsSync(authOf()) ? [authOf()] : []),
    hiddenPaths: () => [join(dataHome(), 'opencode'), join(configHome(), 'opencode')],
    async detect() {
      const version = await versionOf(command);
      if (version === null) return { installed: false, version: null, note: 'OpenCode was not found on this machine.' };
      const tested = version.startsWith(TESTED_MAJOR_MINOR);
      return {
        installed: true,
        version,
        note: tested ? null : `Untested version. This build was tested with ${TESTED_MAJOR_MINOR}.x.`,
      };
    },
    startTurn(options) {
      const confined = options.sandbox !== null;
      realDir(options.home);
      const work = realDir(workHome(options.home, confined));
      // Written fresh before every turn, where this turn can read it.
      const instructions = join(work, 'opencode-instructions.md');
      rmSync(instructions, { force: true, recursive: true });
      writeFileSync(instructions, options.systemPrompt, { mode: 0o600 });
      return runLineProcess({
        command,
        args: openCodeArgs(options),
        cwd: options.cwd,
        env: {
          ...agentDirs(options.home, confined),
          PWD: options.cwd,
          // The task's folder is the agent's to write, so an opencode.json or .opencode folder
          // there could loosen the rules below. OpenCode reads neither while this is set.
          OPENCODE_DISABLE_PROJECT_CONFIG: '1',
          OPENCODE_CONFIG_CONTENT: JSON.stringify(openCodeConfig(options, instructions)),
          ...(options.tools ? { [TOKEN_ENV]: options.tools.token } : {}),
        },
        stdin: options.prompt,
        sandbox: options.sandbox,
        onLine: openCodeReader(),
      });
    },
  };
}
