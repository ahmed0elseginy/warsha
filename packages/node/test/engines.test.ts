import { describe, expect, it } from 'vitest';
import { claudeArgs, readClaudeLine } from '../src/engines/claude.js';
import { codexArgs, readCodexLine } from '../src/engines/codex.js';
import { openCodeArgs, openCodeConfig, openCodeReader } from '../src/engines/opencode.js';
import type { EngineEvent, TurnOptions } from '../src/engines/types.js';

const options: TurnOptions = {
  cwd: '/work/T-1',
  prompt: 'Do the thing',
  systemPrompt: 'You are Naml.',
  resumeRef: null,
  model: null,
  permissionMode: 'supervised',
  home: '/data/agents/a1',
  context: { agentName: 'Naml', role: 'backend', taskKey: 'T-1', stageKey: 'build' },
  tools: { url: 'http://127.0.0.1:4517/mcp', token: 'secret-token' },
  sandbox: null,
};

function read(reader: (raw: unknown, emit: (e: EngineEvent) => void) => ReturnType<typeof readClaudeLine>, lines: unknown[]) {
  const events: EngineEvent[] = [];
  let result;
  for (const line of lines) result = reader(line, (e) => events.push(e)) ?? result;
  return { events, result };
}

describe('Claude Code adapter', () => {
  // These lines are the shapes Claude Code 2.1.345 printed on this machine.
  it('reads a session, text, a tool call with its result, and the final usage', () => {
    const { events, result } = read(readClaudeLine, [
      { type: 'system', subtype: 'init', session_id: '93c4e5d8', tools: [] },
      { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Let me look.' }, { type: 'text', text: 'Looking.' }] } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu_1', name: 'Bash', input: { command: 'ls' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: [{ type: 'text', text: 'README.md' }] }] } },
      { type: 'rate_limit_event', rate_limit_info: {} },
      { type: 'system', subtype: 'post_turn_summary' },
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        total_cost_usd: 0.002,
        usage: { input_tokens: 2, cache_creation_input_tokens: 8800, cache_read_input_tokens: 25387, output_tokens: 4 },
      },
    ]);

    expect(events).toEqual([
      { type: 'session', ref: '93c4e5d8' },
      { type: 'item', item: { kind: 'thinking', text: 'Let me look.' } },
      { type: 'item', item: { kind: 'text', text: 'Looking.' } },
      { type: 'item', item: { kind: 'tool_call', callId: 'tu_1', tool: 'Bash', input: '{"command":"ls"}' } },
      { type: 'item', item: { kind: 'tool_result', callId: 'tu_1', ok: true, output: 'README.md' } },
    ]);
    expect(result).toEqual({ outcome: 'completed', error: null, usage: { inputTokens: 34189, outputTokens: 4, costUsd: 0.002 } });
  });

  it('reports an error result as a failed turn', () => {
    const { result } = read(readClaudeLine, [{ type: 'result', subtype: 'error_max_turns', is_error: true, result: '' }]);
    expect(result).toMatchObject({ outcome: 'failed', error: 'Claude Code reported "error_max_turns"' });
  });

  it('keeps Claude Code’s own error replies (signed out) as notices, not as the agent speaking', () => {
    const { events, result } = read(readClaudeLine, [
      { type: 'assistant', isApiErrorMessage: true, message: { model: '<synthetic>', content: [{ type: 'text', text: 'Login expired · Run /login' }] } },
      { type: 'result', subtype: 'success', is_error: true, result: 'Login expired · Run /login' },
    ]);
    expect(events).toEqual([{ type: 'item', item: { kind: 'notice', text: 'Login expired · Run /login' } }]);
    expect(result).toMatchObject({ outcome: 'failed', error: 'Login expired · Run /login' });
  });

  it('builds a command line that keeps the user’s own settings out and routes approvals to the node', () => {
    const args = claudeArgs(options, '/data/agents/a1/mcp.json');
    const value = (flag: string) => args[args.indexOf(flag) + 1];

    expect(args).not.toContain('Do the thing');
    expect(JSON.stringify(args)).not.toContain('secret-token');
    expect(value('--setting-sources')).toBe('');
    expect(args).toContain('--strict-mcp-config');
    expect(value('--permission-mode')).toBe('manual');
    expect(value('--permission-prompt-tool')).toBe('mcp__warsha__approve');
    expect(args).not.toContain('--resume');
  });

  it('maps each permission mode, and asks nobody only for full access', () => {
    const mode = (permissionMode: TurnOptions['permissionMode']) => {
      const args = claudeArgs({ ...options, permissionMode, resumeRef: 'abc' }, '/x/mcp.json');
      return [args[args.indexOf('--permission-mode') + 1], args.includes('--permission-prompt-tool'), args[args.indexOf('--resume') + 1]];
    };
    expect(mode('supervised')).toEqual(['manual', true, 'abc']);
    expect(mode('accept-edits')).toEqual(['acceptEdits', true, 'abc']);
    expect(mode('auto')).toEqual(['acceptEdits', true, 'abc']);
    expect(mode('full-access')).toEqual(['bypassPermissions', false, 'abc']);
    expect(claudeArgs({ ...options, tools: null }, null)).toContain('none');
  });
});

describe('Codex adapter', () => {
  // Shapes taken from the Codex documentation. Not yet checked against a real Codex.
  it('reads a thread id, a command, a message and token usage', () => {
    const { events, result } = read(readCodexLine, [
      { type: 'thread.started', thread_id: '0199a213' },
      { type: 'turn.started' },
      { type: 'item.started', item: { id: 'item_1', type: 'command_execution', command: 'bash -lc ls', status: 'in_progress' } },
      { type: 'item.completed', item: { id: 'item_1', type: 'command_execution', command: 'bash -lc ls', aggregated_output: 'README.md\n', exit_code: 0, status: 'completed' } },
      { type: 'item.completed', item: { id: 'item_2', type: 'file_change', changes: [{ path: 'src/a.ts', kind: 'update' }] } },
      { type: 'item.completed', item: { id: 'item_3', type: 'agent_message', text: 'Done.' } },
      { type: 'turn.completed', usage: { input_tokens: 24763, cached_input_tokens: 24448, output_tokens: 122 } },
    ]);

    expect(events).toEqual([
      { type: 'session', ref: '0199a213' },
      { type: 'item', item: { kind: 'tool_call', callId: 'item_1', tool: 'shell', input: 'bash -lc ls' } },
      { type: 'item', item: { kind: 'tool_result', callId: 'item_1', ok: true, output: 'README.md\n' } },
      { type: 'item', item: { kind: 'notice', text: 'Changed files:\nupdate src/a.ts' } },
      { type: 'item', item: { kind: 'text', text: 'Done.' } },
    ]);
    expect(result).toEqual({ outcome: 'completed', error: null, usage: { inputTokens: 24763, outputTokens: 122, costUsd: null } });
  });

  it('reports a failed turn', () => {
    const { result } = read(readCodexLine, [{ type: 'turn.failed', error: { message: 'model overloaded' } }]);
    expect(result).toEqual({ outcome: 'failed', error: 'model overloaded', usage: null });
  });

  it('maps permission modes to the sandbox, keeps the token out of the command line, and resumes', () => {
    const sandbox = (permissionMode: TurnOptions['permissionMode']) => {
      const args = codexArgs({ ...options, permissionMode });
      return args[args.indexOf('--sandbox') + 1];
    };
    expect(sandbox('supervised')).toBe('read-only');
    expect(sandbox('accept-edits')).toBe('workspace-write');
    expect(sandbox('full-access')).toBe('danger-full-access');

    const args = codexArgs({ ...options, resumeRef: '0199a213' });
    expect(JSON.stringify(args)).not.toContain('secret-token');
    expect(args).not.toContain('Do the thing');
    expect(args.slice(-3)).toEqual(['resume', '0199a213', '-']);
    expect(args).toContain('mcp_servers.warsha.bearer_token_env_var="WARSHA_AGENT_TOKEN"');
  });
});

describe('OpenCode adapter', () => {
  // These lines are the shapes OpenCode 1.18.32 printed on this machine.
  const session = 'ses_d7c613b93ffe';
  it('reads a session once, a finished tool, thinking and text, and adds up every step', () => {
    const { events, result } = read(openCodeReader(), [
      { type: 'step_start', sessionID: session, part: { type: 'step-start' } },
      {
        type: 'tool_use',
        sessionID: session,
        part: { type: 'tool', tool: 'bash', callID: 'call_1', state: { status: 'completed', input: { command: 'ls' }, output: 'a.txt\n' } },
      },
      { type: 'step_finish', sessionID: session, part: { reason: 'tool-calls', tokens: { input: 16679, output: 37, reasoning: 1, cache: { write: 0, read: 1792 } }, cost: 0.01 } },
      { type: 'step_start', sessionID: session, part: { type: 'step-start' } },
      { type: 'reasoning', sessionID: session, part: { type: 'reasoning', text: 'The list is short.' } },
      { type: 'text', sessionID: session, part: { type: 'text', text: 'DONE' } },
      { type: 'step_finish', sessionID: session, part: { reason: 'stop', tokens: { input: 16744, output: 4, reasoning: 0, cache: { write: 0, read: 1792 } }, cost: 0.02 } },
    ]);
    expect(events).toEqual([
      { type: 'session', ref: session },
      { type: 'item', item: { kind: 'tool_call', callId: 'call_1', tool: 'bash', input: '{"command":"ls"}' } },
      { type: 'item', item: { kind: 'tool_result', callId: 'call_1', ok: true, output: 'a.txt\n' } },
      { type: 'item', item: { kind: 'thinking', text: 'The list is short.' } },
      { type: 'item', item: { kind: 'text', text: 'DONE' } },
    ]);
    expect(result?.outcome).toBe('completed');
    expect(result?.usage?.inputTokens).toBe(16679 + 1792 + 16744 + 1792);
    expect(result?.usage?.outputTokens).toBe(37 + 1 + 4);
    expect(result?.usage?.costUsd).toBeCloseTo(0.03);
  });

  it('reports a failed tool and an error line', () => {
    const { events, result } = read(openCodeReader(), [
      { type: 'tool_use', sessionID: session, part: { tool: 'edit', callID: 'c2', state: { status: 'error', input: {}, error: 'File not found' } } },
      { type: 'error', sessionID: session, error: { name: 'UnknownError', data: { message: 'Unexpected server error.' } } },
    ]);
    expect(events[2]).toEqual({ type: 'item', item: { kind: 'tool_result', callId: 'c2', ok: false, output: 'File not found' } });
    expect(result).toEqual({ outcome: 'failed', error: 'Unexpected server error.', usage: null });
  });

  it('takes tools away by mode, keeps the prompt and token off the command line, and resumes', () => {
    const permission = (permissionMode: TurnOptions['permissionMode']) =>
      openCodeConfig({ ...options, permissionMode }, '/i.md').permission as Record<string, string>;
    const supervised = permission('supervised');
    expect(supervised['*']).toBe('deny');
    expect(supervised).toMatchObject({ read: 'allow', grep: 'allow', warsha_update_task: 'allow', external_directory: 'deny' });
    expect(supervised.edit).toBeUndefined();
    expect(supervised.bash).toBeUndefined();
    expect(supervised.warsha_approve).toBeUndefined();
    expect(permission('accept-edits')).toMatchObject({ '*': 'deny', edit: 'allow' });
    expect(permission('accept-edits').bash).toBeUndefined();
    expect(permission('auto')).toMatchObject({ '*': 'deny', edit: 'allow', bash: 'allow', external_directory: 'deny' });
    expect(permission('full-access')).toEqual({ '*': 'allow' });

    const config = openCodeConfig(options, '/i.md');
    expect(JSON.stringify(config)).not.toContain('secret-token');
    expect(JSON.stringify(config)).toContain('{env:WARSHA_AGENT_TOKEN}');
    expect(config.instructions).toEqual(['/i.md']);

    const args = openCodeArgs({ ...options, resumeRef: session, model: 'opencode/big-pickle' });
    expect(args).not.toContain('Do the thing');
    expect(args).toEqual(['run', '--format', 'json', '--thinking', '--dir', '/work/T-1', '--model', 'opencode/big-pickle', '--session', session]);
  });
});
