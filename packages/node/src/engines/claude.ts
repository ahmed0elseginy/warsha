import { execFile } from 'node:child_process';
import { existsSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { EngineModel, EngineSignIn, PermissionMode } from '@warsha/contracts';
import { resolveCommand, runLineProcess, versionOf } from './process.js';
import { clip, realDir, workHome, type EngineAdapter, type EngineEvent, type SignInSupport, type TurnOptions, type TurnResult } from './types.js';

/** The versions this adapter was written and run against. */
const TESTED_MAJOR_MINOR = '2.1';
const MCP_SERVER = 'warsha';

const MODES: Record<PermissionMode, string> = {
  supervised: 'manual',
  'accept-edits': 'acceptEdits',
  auto: 'acceptEdits',
  'full-access': 'bypassPermissions',
};

interface Block {
  type?: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  is_error?: boolean;
  content?: unknown;
}

function blocksOf(line: Record<string, unknown>): Block[] {
  const message = line.message as { content?: unknown } | undefined;
  return Array.isArray(message?.content) ? (message.content as Block[]) : [];
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as Block[]).map((part) => (typeof part.text === 'string' ? part.text : `[${part.type ?? 'data'}]`)).join('\n');
}

/** Reads one line of Claude Code's `stream-json` output. */
export function readClaudeLine(raw: unknown, emit: (event: EngineEvent) => void): TurnResult | void {
  const line = raw as Record<string, unknown>;
  if (line.type === 'system' && line.subtype === 'init' && typeof line.session_id === 'string') {
    emit({ type: 'session', ref: line.session_id });
    return;
  }
  if (line.type === 'stream_event') {
    // Words as they are written. A subagent's are not the agent's reply, and thinking is not shown live.
    const event = line.event as { type?: unknown; delta?: { type?: unknown; text?: unknown } } | undefined;
    if (typeof line.parent_tool_use_id !== 'string' && event?.type === 'content_block_delta' && event.delta?.type === 'text_delta' && typeof event.delta.text === 'string') {
      emit({ type: 'typing', add: event.delta.text });
    }
    return;
  }
  if (line.type === 'assistant') {
    // What a subagent says is for the agent that started it, not its reply to the owner.
    const inner = typeof line.parent_tool_use_id === 'string';
    // Claude Code writes its own errors (signed out, a limit reached) as a made-up reply. That is
    // the workshop speaking, not the agent, so it is kept as a notice and never shown as a reply.
    const synthetic = line.isApiErrorMessage === true || (line.message as { model?: unknown } | undefined)?.model === '<synthetic>';
    for (const block of blocksOf(line)) {
      if (block.type === 'text' && block.text) emit({ type: 'item', item: inner && !synthetic ? { kind: 'thinking', text: clip(block.text, 4000) } : { kind: synthetic ? 'notice' : 'text', text: block.text } });
      else if (block.type === 'thinking' && block.thinking) {
        emit({ type: 'item', item: { kind: 'thinking', text: clip(block.thinking, 4000) } });
      } else if (block.type === 'tool_use') {
        emit({
          type: 'item',
          item: { kind: 'tool_call', callId: block.id ?? '', tool: block.name ?? 'tool', input: clip(JSON.stringify(block.input ?? {}), 2000) },
        });
      }
    }
    return;
  }
  if (line.type === 'user') {
    for (const block of blocksOf(line)) {
      if (block.type !== 'tool_result') continue;
      emit({
        type: 'item',
        item: { kind: 'tool_result', callId: block.tool_use_id ?? '', ok: block.is_error !== true, output: clip(resultText(block.content), 4000) },
      });
    }
    return;
  }
  if (line.type === 'result') {
    const usage = line.usage as { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } | undefined;
    const failed = line.is_error === true || (typeof line.subtype === 'string' && line.subtype !== 'success');
    return {
      outcome: failed ? 'failed' : 'completed',
      error: failed ? (typeof line.result === 'string' && line.result !== '' ? line.result : `Claude Code reported "${String(line.subtype)}"`) : null,
      usage: usage
        ? {
            inputTokens: (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
            outputTokens: usage.output_tokens ?? 0,
            costUsd: typeof line.total_cost_usd === 'number' ? line.total_cost_usd : null,
          }
        : null,
    };
  }
}

/** The command line for one turn, as an argument array. Exported so tests can read it. */
export function claudeArgs(options: TurnOptions, mcpConfigFile: string | null): string[] {
  const args = [
    '--print',
    '--output-format', 'stream-json',
    '--verbose',
    // Words as they are written, so a reply is read while it grows.
    '--include-partial-messages',
    // The user's own hooks, plugins and MCP servers stay out of agent sessions, and nothing
    // is written to the user's Claude Code settings. Sign-in is still the user's.
    '--setting-sources', '',
    '--strict-mcp-config',
    '--permission-mode', MODES[options.permissionMode],
    '--append-system-prompt', options.systemPrompt,
  ];
  if (mcpConfigFile) {
    args.push('--mcp-config', mcpConfigFile);
    if (options.permissionMode !== 'full-access') {
      args.push('--permission-prompt-tool', `mcp__${MCP_SERVER}__approve`);
    }
  } else if (options.permissionMode !== 'full-access') {
    // Nobody can be asked, so anything that would ask is refused.
    args.push('--permission-prompts', 'none');
  }
  // Its skills are read without asking: a `//` rule is an absolute path to Claude Code.
  if (options.skillsDir && options.permissionMode !== 'full-access') args.push('--allowedTools', `Read(/${rulePath(options.skillsDir)}/**)`);
  if (options.model) args.push('--model', options.model);
  if (options.effort) args.push('--effort', options.effort);
  if (options.resumeRef) args.push('--resume', options.resumeRef);
  return args;
}

/** Where the person's own Claude Code keeps its sign-in on Linux. */
const userConfig = (): string => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
const credentialsOf = (): string => join(userConfig(), '.credentials.json');

/**
 * A Claude Code settings folder of the agent's own, with only the person's sign-in linked in.
 * The person's settings, hooks, plugins and history stay out of reach, and a sandboxed agent
 * cannot plant a hook that the person's own Claude Code would later run. Confined and
 * unconfined turns keep separate folders, so nothing a confined turn wrote there is ever read by
 * an unconfined one. Linux only: elsewhere the sign-in lives in the system keychain, and Claude
 * Code runs with the person's folder.
 */
function agentConfig(home: string, confined: boolean): string | null {
  if (process.platform !== 'linux') return null;
  const dir = realDir(join(realDir(workHome(home, confined)), 'claude'));
  const link = join(dir, '.credentials.json');
  const points = (() => {
    try {
      return readlinkSync(link);
    } catch {
      return null;
    }
  })();
  // A link that a turn replaced or pointed elsewhere is put back.
  if (points !== credentialsOf()) {
    // Not recursive: whatever sits there is removed itself, never anything it points into.
    try {
      rmSync(link, { force: true });
    } catch {
      rmSync(link, { force: true, recursive: true });
    }
    if (existsSync(credentialsOf())) symlinkSync(credentialsOf(), link);
  }
  return dir;
}

/** What `--effort` takes, as Claude Code 2.1 lists them. */
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const CLAUDE_MODELS: EngineModel[] = [
  ['opus', 'Opus'],
  ['sonnet', 'Sonnet'],
  ['haiku', 'Haiku'],
].map(([id, name]) => ({ id: id!, name: name!, provider: null, free: false, context: null, tools: true, efforts: CLAUDE_EFFORTS }));

/** An Anthropic API key, or a long-lived sign-in token from `claude setup-token`. */
export function claudeKindOf(value: string): 'api-key' | 'token' | null {
  const v = value.trim();
  if (!/^sk-ant-[A-Za-z0-9_-]{16,}$/.test(v)) return null;
  if (v.startsWith('sk-ant-oat')) return 'token';
  if (v.startsWith('sk-ant-api')) return 'api-key';
  return null;
}

/**
 * The environment that makes Claude Code use a saved value. The other variable is emptied, which
 * Claude Code reads as unset: a token would win over a key the owner chose instead.
 */
export function claudeSignInEnv(saved: string | null | undefined): Record<string, string> {
  const kind = saved ? claudeKindOf(saved) : null;
  if (!saved || !kind) return {};
  return kind === 'token' ? { CLAUDE_CODE_OAUTH_TOKEN: saved.trim(), ANTHROPIC_API_KEY: '' } : { ANTHROPIC_API_KEY: saved.trim(), CLAUDE_CODE_OAUTH_TOKEN: '' };
}

const METHODS: Record<string, EngineSignIn['method']> = { 'claude.ai': 'subscription', api_key: 'api-key', oauth_token: 'token', console: 'console' };

/** Reads what `claude auth status --json` printed. Exported for tests. */
export function readClaudeStatus(out: string): Omit<EngineSignIn, 'saved' | 'command' | 'keys'> {
  let json: { loggedIn?: unknown; authMethod?: unknown; loginExpiresAt?: unknown };
  try {
    json = JSON.parse(out) as typeof json;
  } catch {
    return { state: 'unknown', method: null, expiresAt: null };
  }
  if (typeof json.loggedIn !== 'boolean') return { state: 'unknown', method: null, expiresAt: null };
  const method = typeof json.authMethod === 'string' && json.authMethod !== 'none' ? (METHODS[json.authMethod] ?? 'other') : null;
  const expires = typeof json.loginExpiresAt === 'string' && !Number.isNaN(Date.parse(json.loginExpiresAt)) ? new Date(json.loginExpiresAt).toISOString() : null;
  return { state: json.loggedIn ? 'signed-in' : 'signed-out', method: json.loggedIn ? method : null, expiresAt: json.loggedIn ? expires : null };
}

/**
 * A folder as Claude Code's permission rules write it: from the root, with forward slashes. On
 * Windows `C:\\Users\\me` is `/c/Users/me` to it.
 */
export function rulePath(folder: string): string {
  const drive = /^([A-Za-z]):[\\/]/.exec(folder);
  if (!drive) return folder;
  return `/${drive[1]!.toLowerCase()}/${folder.slice(3).replaceAll('\\', '/')}`;
}

function claudeSignIn(command: string): SignInSupport {
  return {
    kindOf: claudeKindOf,
    login: [command, 'auth', 'login'],
    status: (saved) =>
      new Promise((resolve) => {
        // Reads Claude Code's own files and the environment only: nothing is sent anywhere.
        const launch = resolveCommand(command, ['auth', 'status', '--json']);
        execFile(launch.command, launch.args, { timeout: 15_000, windowsHide: true, env: { ...process.env, ...claudeSignInEnv(saved) } }, (_error, stdout) => {
          // Signed out, it may exit non-zero but still print its answer.
          resolve(stdout ? readClaudeStatus(stdout) : { state: 'unknown', method: null, expiresAt: null });
        });
      }),
  };
}

export function claudeAdapter(command = 'claude'): EngineAdapter {
  return {
    id: 'claude-code',
    name: 'Claude Code',
    capabilities: { resume: true, usage: true, permissionRequests: true, sandbox: true, tools: true },
    signIn: claudeSignIn(command),
    efforts: CLAUDE_EFFORTS,
    // Claude Code's own names, which always point at the newest model of each kind.
    models: () => Promise.resolve(CLAUDE_MODELS),
    // The agent's own settings folder sits in its home, which is writable already. The sign-in
    // file is shared with the person, so a token refreshed in a turn stays good outside it.
    statePaths: () => (existsSync(credentialsOf()) ? [credentialsOf()] : []),
    hiddenPaths: () => [userConfig()],
    async detect() {
      const version = await versionOf(command);
      if (version === null) {
        return { installed: false, version: null, note: 'Claude Code was not found on this machine.' };
      }
      const tested = version.startsWith(TESTED_MAJOR_MINOR);
      return {
        installed: true,
        version,
        note: tested ? null : `Untested version. This build was tested with ${TESTED_MAJOR_MINOR}.x.`,
      };
    },
    startTurn(options) {
      let mcpConfigFile: string | null = null;
      const confined = options.sandbox !== null;
      realDir(options.home);
      const configDir = agentConfig(options.home, confined);
      if (options.tools) {
        // Written fresh before every turn, where this turn can read it.
        mcpConfigFile = join(realDir(workHome(options.home, confined)), 'mcp.json');
        rmSync(mcpConfigFile, { force: true, recursive: true });
        const auth = { Authorization: `Bearer ${options.tools.token}` };
        const config = {
          mcpServers: {
            // The owner's tool servers. A local one starts inside this turn's sandbox, as Claude Code does.
            ...Object.fromEntries(
              (options.servers ?? []).map((s) => [s.name, s.kind === 'local' ? { type: 'stdio', command: s.command, args: s.args } : { type: 'http', url: s.url, headers: auth }]),
            ),
            [MCP_SERVER]: { type: 'http', url: options.tools.url, headers: auth },
          },
        };
        writeFileSync(mcpConfigFile, JSON.stringify(config), { mode: 0o600 });
      }
      return runLineProcess({
        command,
        args: claudeArgs(options, mcpConfigFile),
        cwd: options.cwd,
        // An approval can wait on a person for a long time.
        env: { MCP_TOOL_TIMEOUT: String(24 * 60 * 60 * 1000), ...(configDir ? { CLAUDE_CONFIG_DIR: configDir } : {}), ...claudeSignInEnv(options.signIn) },
        stdin: options.prompt,
        sandbox: options.sandbox,
        onLine: readClaudeLine,
      });
    },
  };
}
