import type { PermissionMode } from '@warsha/contracts';
import { runLineProcess, versionOf } from './process.js';
import { clip, type EngineAdapter, type EngineEvent, type TurnOptions, type TurnResult } from './types.js';

const TOKEN_ENV = 'WARSHA_AGENT_TOKEN';

/**
 * `codex exec` cannot stop to ask a person, so the modes map to its sandbox instead:
 * Supervised can read and nothing else.
 */
const SANDBOX: Record<PermissionMode, string> = {
  supervised: 'read-only',
  'accept-edits': 'workspace-write',
  auto: 'workspace-write',
  'full-access': 'danger-full-access',
};

interface Item {
  id?: string;
  type?: string;
  text?: string;
  command?: string;
  aggregated_output?: string;
  exit_code?: number | null;
  status?: string;
  changes?: { path?: string; kind?: string }[];
  server?: string;
  tool?: string;
  message?: string;
}

/** Reads one line of `codex exec --json` output. */
export function readCodexLine(raw: unknown, emit: (event: EngineEvent) => void): TurnResult | void {
  const line = raw as Record<string, unknown>;
  const item = line.item as Item | undefined;
  switch (line.type) {
    case 'thread.started':
      if (typeof line.thread_id === 'string') emit({ type: 'session', ref: line.thread_id });
      return;
    case 'item.started':
      if (item?.type === 'command_execution') {
        emit({ type: 'item', item: { kind: 'tool_call', callId: item.id ?? '', tool: 'shell', input: clip(item.command ?? '', 2000) } });
      } else if (item?.type === 'mcp_tool_call') {
        emit({ type: 'item', item: { kind: 'tool_call', callId: item.id ?? '', tool: `${item.server ?? 'mcp'}.${item.tool ?? 'tool'}`, input: '' } });
      }
      return;
    case 'item.completed':
      if (!item) return;
      if (item.type === 'agent_message' && item.text) emit({ type: 'item', item: { kind: 'text', text: item.text } });
      else if (item.type === 'reasoning' && item.text) emit({ type: 'item', item: { kind: 'thinking', text: clip(item.text, 4000) } });
      else if (item.type === 'command_execution') {
        emit({
          type: 'item',
          item: { kind: 'tool_result', callId: item.id ?? '', ok: item.exit_code === 0, output: clip(item.aggregated_output ?? '', 4000) },
        });
      } else if (item.type === 'mcp_tool_call') {
        emit({ type: 'item', item: { kind: 'tool_result', callId: item.id ?? '', ok: item.status !== 'failed', output: '' } });
      } else if (item.type === 'file_change') {
        const list = (item.changes ?? []).map((c) => `${c.kind ?? 'change'} ${c.path ?? ''}`).join('\n');
        emit({ type: 'item', item: { kind: 'notice', text: `Changed files:\n${list}` } });
      } else if (item.type === 'error' && item.message) {
        emit({ type: 'item', item: { kind: 'notice', text: item.message } });
      }
      return;
    case 'turn.completed': {
      const usage = line.usage as { input_tokens?: number; output_tokens?: number } | undefined;
      return {
        outcome: 'completed',
        error: null,
        // Codex reports tokens, not money.
        usage: usage ? { inputTokens: usage.input_tokens ?? 0, outputTokens: usage.output_tokens ?? 0, costUsd: null } : null,
      };
    }
    case 'turn.failed': {
      const error = line.error as { message?: string } | undefined;
      return { outcome: 'failed', error: error?.message ?? 'Codex reported a failed turn.', usage: null };
    }
    case 'error':
      emit({ type: 'item', item: { kind: 'notice', text: typeof line.message === 'string' ? line.message : 'Codex reported an error.' } });
      return;
  }
}

/** The command line for one turn, as an argument array. Exported so tests can read it. */
export function codexArgs(options: TurnOptions): string[] {
  const args = ['exec', '--json', '--skip-git-repo-check', '--cd', options.cwd, '--sandbox', SANDBOX[options.permissionMode]];
  if (options.model) args.push('--model', options.model);
  if (options.effort) args.push('-c', `model_reasoning_effort=${JSON.stringify(options.effort)}`);
  if (options.tools) {
    // Config is passed per run, so the user's own ~/.codex/config.toml is never edited.
    args.push('-c', `mcp_servers.warsha.url=${JSON.stringify(options.tools.url)}`);
    args.push('-c', `mcp_servers.warsha.bearer_token_env_var=${JSON.stringify(TOKEN_ENV)}`);
    for (const server of options.servers ?? []) {
      const key = `mcp_servers.${server.name}`;
      if (server.kind === 'local') {
        args.push('-c', `${key}.command=${JSON.stringify(server.command)}`, '-c', `${key}.args=${JSON.stringify(server.args)}`);
      } else {
        args.push('-c', `${key}.url=${JSON.stringify(server.url)}`, '-c', `${key}.bearer_token_env_var=${JSON.stringify(TOKEN_ENV)}`);
      }
    }
  }
  args.push('-c', `developer_instructions=${JSON.stringify(options.systemPrompt)}`);
  if (options.resumeRef) args.push('resume', options.resumeRef);
  // "-" makes Codex read the prompt from stdin.
  args.push('-');
  return args;
}

export function codexAdapter(command = 'codex'): EngineAdapter {
  return {
    id: 'codex',
    name: 'Codex',
    // Codex confines itself with its own --sandbox flag. The node does not wrap it a second
    // time, and since that was never run here, it is not counted as sandboxed.
    capabilities: { resume: true, usage: true, permissionRequests: false, sandbox: false, tools: true },
    efforts: ['minimal', 'low', 'medium', 'high'],
    async detect() {
      const version = await versionOf(command);
      if (version === null) return { installed: false, version: null, note: 'Codex was not found on this machine.' };
      return {
        installed: true,
        version,
        note: 'This adapter was written from the Codex documentation and has not been run against a real Codex yet.',
      };
    },
    startTurn(options) {
      return runLineProcess({
        command,
        args: codexArgs(options),
        cwd: options.cwd,
        env: options.tools ? { [TOKEN_ENV]: options.tools.token } : {},
        stdin: options.prompt,
        onLine: readCodexLine,
      });
    },
  };
}
