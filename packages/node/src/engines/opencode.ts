import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import type { EngineModel, EngineSignIn, PermissionMode } from '@warsha/contracts';
import { TOOL_DEFINITIONS } from '../runtime.js';
import { resolveCommand, runLineProcess, versionOf } from './process.js';
import { runServerTurn } from './opencodeServer.js';
import { clip, realDir, workHome, type EngineAdapter, type EngineEvent, type ExtraServer, type SignInSupport, type TurnOptions, type TurnResult } from './types.js';

/** The version this adapter was written and run against. */
const TESTED_MAJOR_MINOR = '1.19';
const TOKEN_ENV = 'WARSHA_AGENT_TOKEN';
/** What XDG_CONFIG_HOME was before Warsha pointed OpenCode at a folder of its own; empty when unset. */
const OWN_CONFIG_ENV = 'WARSHA_OWN_CONFIG_HOME';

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

export function openCodePermissions(mode: PermissionMode, servers: ExtraServer[] = [], skillsDir: string | null = null, asking = false): Record<string, string | Record<string, string>> {
  if (mode === 'full-access') return { '*': 'allow' };
  if (asking) {
    // Through its server OpenCode can ask the owner, as Claude Code does: what a mode would
    // refuse is asked about instead. Edits are asked about only in Supervised; in Auto the node
    // lets a short list of harmless commands through by itself. Subagents ask the same way.
    const ask = [...RUN_TOOLS.filter((t) => t !== 'task'), ...servers.flatMap((s) => s.tools.map((tool) => `${s.name}_${tool}`))];
    return {
      '*': 'deny',
      ...allow([...READ_TOOLS, ...WARSHA_TOOLS, 'task', ...(mode === 'supervised' ? [] : ['edit'])]),
      ...Object.fromEntries([...ask, ...(mode === 'supervised' ? ['edit'] : [])].map((name) => [name, 'ask'])),
      external_directory: skillsDir ? { '*': 'ask', [`${skillsDir}/**`]: 'allow' } : 'ask',
    };
  }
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
        const error = line.error as { name?: string; data?: { message?: string; statusCode?: number } } | undefined;
        // The kind of error and the HTTP status say what the owner can do about it (sign in, wait), so they are kept.
        const said = error?.data?.message ?? null;
        const kind = error?.name && error.name !== 'UnknownError' && !said?.includes(error.name) ? error.name : null;
        const status = typeof error?.data?.statusCode === 'number' ? ` (HTTP ${error.data.statusCode})` : '';
        const message = said ? `${kind ? `${kind}: ` : ''}${said}${status}` : kind ? `${kind}${status}` : 'OpenCode reported an error.';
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
  if (options.effort) args.push('--variant', options.effort);
  if (options.resumeRef) args.push('--session', options.resumeRef);
  // No message argument: the prompt goes in on stdin, so it never shows in a process list.
  return args;
}

/**
 * Reads JSON with comments and trailing commas, as OpenCode's own config files are written.
 * Comments inside strings (an address with `//`) are kept. Throws on anything else.
 */
export function parseJsonc(text: string): unknown {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i === -1) throw new Error('A comment is not closed.');
      i++;
    } else out += c;
  }
  // Trailing commas, again outside strings only.
  let json = '';
  for (let i = 0; i < out.length; i++) {
    const c = out[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < out.length && out[j] !== '"') j += out[j] === '\\' ? 2 : 1;
      json += out.slice(i, j + 1);
      i = j;
    } else if (c === ',' && /^\s*[}\]]/.test(out.slice(i + 1, i + 200))) {
      // Dropped.
    } else json += c;
  }
  return JSON.parse(json);
}

/** What an agent of OpenCode may not set for itself: what it may do. Warsha's rules decide that. */
const AGENT_RULES = new Set(['permission', 'tools']);

/**
 * The parts of the owner's own OpenCode config an agent gets: providers (their own models, local
 * servers such as Ollama), the default models, which providers are on, and their OpenCode agents
 * without any rule about what those may do. Never permissions, tool servers, plugins or
 * instructions: Warsha gives those itself, and plugins run code that could undo its rules.
 */
export function carriedConfig(owner: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of ['provider', 'model', 'small_model', 'enabled_providers', 'disabled_providers']) {
    if (owner[key] !== undefined) out[key] = owner[key];
  }
  const agents = owner.agent;
  if (agents && typeof agents === 'object' && !Array.isArray(agents)) {
    out.agent = Object.fromEntries(
      Object.entries(agents as Record<string, unknown>)
        .filter(([, a]) => a && typeof a === 'object' && !Array.isArray(a))
        .map(([name, a]) => [name, Object.fromEntries(Object.entries(a as Record<string, unknown>).filter(([k]) => !AGENT_RULES.has(k)))]),
    );
  }
  return out;
}

/**
 * An OpenCode agent written as a Markdown file, with its rules about what it may do taken out of
 * the front matter (`permission:` and `tools:`, with everything indented under them).
 */
export function withoutAgentRules(markdown: string): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown);
  if (!match) return markdown;
  const kept: string[] = [];
  let dropping = false;
  for (const line of match[1]!.split(/\r?\n/)) {
    const top = /^([A-Za-z_][\w-]*)\s*:/.exec(line);
    if (top) dropping = AGENT_RULES.has(top[1]!);
    else if (line.trim() !== '' && !/^\s/.test(line)) dropping = false;
    if (!dropping) kept.push(line);
  }
  return `---\n${kept.join('\n')}\n---${markdown.slice(match[0].length)}`;
}

/** The owner's OpenCode config, from the first of its files that exists. Empty when none reads. */
function ownerConfig(): Record<string, unknown> {
  for (const name of ['opencode.jsonc', 'opencode.json', 'config.json']) {
    const file = join(configHome(), 'opencode', name);
    if (!existsSync(file)) continue;
    try {
      const parsed = parseJsonc(readFileSync(file, 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return {};
}

/** Copies the owner's Markdown agents into an agent's own OpenCode settings folder, without their rules. */
function copyOwnerAgents(configDir: string, owners = join(configHome(), 'opencode')): void {
  for (const folder of ['agent', 'agents']) {
    const from = join(owners, folder);
    let names: string[];
    try {
      names = readdirSync(from).filter((n) => n.endsWith('.md') && !n.startsWith('.'));
    } catch {
      continue;
    }
    const to = join(configDir, 'opencode', 'agent');
    mkdirSync(to, { recursive: true, mode: 0o700 });
    for (const name of names.slice(0, 100)) {
      try {
        const text = readFileSync(join(from, name), 'utf8');
        if (text.length <= 64_000) writeFileSync(join(to, name), withoutAgentRules(text), { mode: 0o600 });
      } catch {
        // A file that cannot be read is left out.
      }
    }
  }
}

/** Reads what `opencode models --verbose` printed: a `provider/model` line, then its JSON. */
export function readOpenCodeModels(out: string): EngineModel[] {
  const models: EngineModel[] = [];
  const blocks = out.split(/\r?\n(?=[^\s{}"\]][^\s]*\/\S+\r?\n\{)/);
  for (const block of blocks) {
    const nl = block.indexOf('\n');
    const id = block.slice(0, nl).trim();
    if (!/^[^\s/]+\/\S+$/.test(id)) continue;
    let m: {
      name?: unknown;
      providerID?: unknown;
      status?: unknown;
      cost?: { input?: unknown; output?: unknown };
      limit?: { context?: unknown };
      capabilities?: { toolcall?: unknown };
      variants?: unknown;
    };
    try {
      m = JSON.parse(block.slice(nl + 1)) as typeof m;
    } catch {
      continue;
    }
    if (m.status === 'deprecated') continue;
    models.push({
      id,
      name: typeof m.name === 'string' && m.name ? m.name : id.slice(id.indexOf('/') + 1),
      provider: typeof m.providerID === 'string' ? m.providerID : id.slice(0, id.indexOf('/')),
      free: m.cost?.input === 0 && m.cost?.output === 0,
      context: typeof m.limit?.context === 'number' && m.limit.context > 0 ? Math.round(m.limit.context) : null,
      tools: m.capabilities?.toolcall !== false,
      efforts: m.variants && typeof m.variants === 'object' ? Object.keys(m.variants).filter((v) => /^[a-z0-9][a-z0-9_-]{0,23}$/.test(v)) : [],
    });
  }
  return models.slice(0, 2000);
}

/** The providers the owner signed OpenCode in to, from its sign-in file: names only. */
export function readOpenCodeProviders(authJson: string): string[] {
  try {
    const parsed = JSON.parse(authJson) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.keys(parsed).filter((k) => /^[\w.-]{1,60}$/.test(k)).sort() : [];
  } catch {
    return [];
  }
}

function openCodeSignIn(command: string): SignInSupport {
  return {
    login: [command, 'auth', 'login'],
    status: () => {
      let providers: string[] = [];
      try {
        providers = readOpenCodeProviders(readFileSync(authOf(), 'utf8'));
      } catch {
        // No sign-in file yet.
      }
      const state: EngineSignIn['state'] = providers.length > 0 ? 'signed-in' : 'signed-out';
      return Promise.resolve({ state, method: providers.length > 0 ? 'other' : null, expiresAt: null, providers });
    },
  };
}

/**
 * The config for one turn, passed in OPENCODE_CONFIG_CONTENT, so the person's own
 * opencode.json is never edited. The token stays in the environment: OpenCode fills in
 * `{env:...}` itself.
 */
export function openCodeConfig(options: TurnOptions, instructionsFile: string, owner: Record<string, unknown> = {}, guardFile: string | null = null): Record<string, unknown> {
  const config: Record<string, unknown> = {
    // The owner's providers, models and agents first; Warsha's rules after, so they win.
    ...carriedConfig(owner),
    autoupdate: false,
    share: 'disabled',
    instructions: [instructionsFile],
    // Warsha's own plugin, and the only one: see SERVER_GUARD.
    ...(guardFile ? { plugin: [pathToFileURL(guardFile).href] } : {}),
    permission: openCodePermissions(options.permissionMode, options.servers, options.skillsDir ?? null, asksThroughServer(options)),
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

/**
 * A plugin loaded into OpenCode's server, before any of the agent's commands can run. OpenCode
 * takes the server's password only from its environment, and hands that environment to every
 * command it runs; this takes the password out once the server has read it. On Linux it also
 * marks the server not dumpable, so its first environment in /proc/<pid>/environ, which still
 * holds the password, can no longer be read by the agent's commands. Tried with OpenCode 1.18.32:
 * the server still checks the password afterwards.
 */
export const SERVER_GUARD = `const hide = () => {
  delete process.env.OPENCODE_SERVER_PASSWORD;
  delete process.env.OPENCODE_SERVER_USERNAME;
  // OpenCode has read its settings by now; the agent's commands get the owner's own folder back.
  const own = process.env.${OWN_CONFIG_ENV};
  if (own !== undefined) {
    if (own) process.env.XDG_CONFIG_HOME = own;
    else delete process.env.XDG_CONFIG_HOME;
    delete process.env.${OWN_CONFIG_ENV};
  }
  if (process.platform !== 'linux') return;
  try {
    const { dlopen, FFIType } = require('bun:ffi');
    const libc = dlopen('libc.so.6', { prctl: { args: [FFIType.i32, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64], returns: FFIType.i32 } });
    libc.symbols.prctl(4, 0, 0, 0, 0); // PR_SET_DUMPABLE, 0
  } catch {}
};
hide();
export const WarshaGuard = async () => {
  hide();
  return {};
};
`;

/**
 * A turn goes through OpenCode's server when someone can be asked. With Full access nothing is
 * asked, but only the server tells what `opencode run` keeps to itself: the reply as it is
 * written, and that a model's limit is reached.
 */
export function asksThroughServer(options: TurnOptions): boolean {
  return options.ask !== undefined;
}

function emptyDir(path: string): string {
  rmSync(path, { force: true, recursive: true });
  return realDir(path);
}

/** Where the person's own OpenCode keeps its sign-in and settings. */
const dataHome = (): string => process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
const configHome = (): string => process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
const authOf = (): string => join(dataHome(), 'opencode', 'auth.json');

/** What OpenCode itself puts in its settings folder for plugins. Made anew it takes minutes, so it stays. */
const PLUGIN_SUPPORT = new Set(['node_modules', 'package.json', 'package-lock.json', 'bun.lock', '.gitignore']);

/**
 * The settings folder OpenCode gets on Windows: one for a project's agents, without the owner's
 * plugins, tool servers and instructions. A memory plugin of the owner's told agents what had been
 * said to other agents. Cleared of everything but OpenCode's plugin support before every turn.
 * The support is borrowed from the owner's folder when it is there (a junction, which needs no
 * rights); otherwise OpenCode sets it up once. Exported for its test.
 */
export function windowsConfig(home: string, owners: string): string {
  const config = realDir(join(dirname(home), 'opencode-config'));
  const dir = realDir(join(config, 'opencode'));
  for (const name of readdirSync(dir)) {
    if (PLUGIN_SUPPORT.has(name)) continue;
    try {
      rmSync(join(dir, name), { force: true, recursive: true });
    } catch {
      // Held open by another agent's turn that is starting; the next turn clears it.
    }
  }
  const modules = join(dir, 'node_modules');
  if (!existsSync(modules) && existsSync(join(owners, 'node_modules')) && existsSync(join(owners, 'package.json'))) {
    try {
      rmSync(modules, { force: true }); // a junction to a folder that is gone
      symlinkSync(join(owners, 'node_modules'), modules, 'junction');
      for (const name of ['package.json', 'package-lock.json']) if (existsSync(join(owners, name))) writeFileSync(join(dir, name), readFileSync(join(owners, name)));
    } catch {
      // OpenCode then sets its plugin support up by itself, once.
    }
  }
  copyOwnerAgents(config, owners);
  return config;
}

/**
 * Folders of the agent's own for OpenCode's data, settings, cache and state, with only the
 * person's sign-in linked in. The person's sessions, plugins and settings stay out of reach,
 * as with Claude Code. Linux only, like the Claude Code folder. On Windows only the settings are
 * the agent's own (see windowsConfig); on macOS OpenCode runs with the person's folders.
 */
function agentDirs(home: string, confined: boolean): Record<string, string> {
  if (process.platform === 'win32') return { XDG_CONFIG_HOME: windowsConfig(home, join(configHome(), 'opencode')), [OWN_CONFIG_ENV]: process.env.XDG_CONFIG_HOME ?? '' };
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
  copyOwnerAgents(dirs.XDG_CONFIG_HOME);
  return dirs;
}

export function openCodeAdapter(command = 'opencode'): EngineAdapter {
  return {
    id: 'opencode',
    name: 'OpenCode',
    // It asks through its server (see opencodeServer.ts); `opencode run` alone could not.
    capabilities: { resume: true, usage: true, permissionRequests: true, sandbox: true, tools: true },
    signIn: openCodeSignIn(command),
    // Listed with the owner's own settings, so their providers and models are in it.
    models: () =>
      new Promise((resolve) => {
        const launch = resolveCommand(command, ['models', '--verbose', '--pure']);
        execFile(launch.command, launch.args, { cwd: tmpdir(), timeout: 60_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true, env: { ...process.env, OPENCODE_DISABLE_PROJECT_CONFIG: '1' } }, (_error, stdout) => {
          resolve(stdout ? readOpenCodeModels(stdout) : []);
        });
      }),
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
      const asking = asksThroughServer(options);
      // Outside every folder the agent can write, and read-only inside its sandbox, so the agent
      // cannot change the code its server loads. Removed when the turn ends.
      const guardDir = asking ? mkdtempSync(join(tmpdir(), 'warsha-guard-')) : null;
      const guard = guardDir ? join(guardDir, 'warsha-guard.js') : null;
      if (guard) writeFileSync(guard, SERVER_GUARD, { mode: 0o400 });
      const env = {
        ...agentDirs(options.home, confined),
        PWD: options.cwd,
        // The task's folder is the agent's to write, so an opencode.json or .opencode folder
        // there could loosen the rules below. OpenCode reads neither while this is set.
        OPENCODE_DISABLE_PROJECT_CONFIG: '1',
        OPENCODE_CONFIG_CONTENT: JSON.stringify(openCodeConfig(options, instructions, process.platform === 'darwin' ? {} : ownerConfig(), guard)),
        ...(options.tools ? { [TOKEN_ENV]: options.tools.token } : {}),
      };
      if (asking) {
        return runServerTurn({
          command,
          cwd: options.cwd,
          env,
          sandbox: options.sandbox && guardDir ? { ...options.sandbox, shown: [...(options.sandbox.shown ?? []), guardDir] } : options.sandbox,
          guardDir,
          prompt: options.prompt,
          resumeRef: options.resumeRef,
          model: options.model,
          effort: options.effort ?? null,
          ask: options.ask!,
          reader: openCodeReader(),
        });
      }
      return runLineProcess({
        command,
        args: openCodeArgs(options),
        cwd: options.cwd,
        env,
        stdin: options.prompt,
        sandbox: options.sandbox,
        onLine: openCodeReader(),
      });
    },
  };
}
