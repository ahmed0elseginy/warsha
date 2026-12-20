import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { openCodeConfig, openCodePermissions, openCodeReader, SERVER_GUARD } from '../src/engines/opencode.js';
import { runServerTurn, touchesServer } from '../src/engines/opencodeServer.js';
import type { EngineEvent, PermissionAsk } from '../src/engines/types.js';
import { options, tempDir } from './helpers.js';

const FAKE = join(import.meta.dirname, 'fakeOpencode.mjs');

// Windows cannot start a script file as a program, so the stand-in runs elsewhere.
describe.skipIf(process.platform === 'win32')('OpenCode through its server', () => {
  it('puts a request before the owner, runs it when allowed, and reads the turn as `opencode run` would', async () => {
    const { running, asked, events } = turnWith('ask', () => ({ allow: true, reason: null }));
    const result = await running.done;
    expect(asked).toEqual([{ tool: 'bash', input: { command: 'echo hi' } }]);
    expect(result).toEqual({ outcome: 'completed', error: null, usage: { inputTokens: 16, outputTokens: 5, costUsd: 0.01 } });
    const items = events.flatMap((e) => (e.type === 'item' ? [e.item] : []));
    // The owner's own message is not the agent's; thinking and text are sent once, whole.
    expect(items.map((i) => i.kind)).toEqual(['thinking', 'tool_call', 'tool_result', 'text']);
    expect(items[0]).toMatchObject({ text: 'Thinking it over' });
    expect(items[2]).toMatchObject({ ok: true, output: 'hi\n' });
    expect(events[0]).toEqual({ type: 'session', ref: 'ses_fake1' });
  }, 20_000);

  it('tells OpenCode no, with the owner’s reason', async () => {
    const { running, events } = turnWith('ask', () => ({ allow: false, reason: 'Not now.' }));
    expect((await running.done).outcome).toBe('completed');
    const result = events.flatMap((e) => (e.type === 'item' && e.item.kind === 'tool_result' ? [e.item] : []));
    expect(result[0]).toMatchObject({ ok: false, output: 'rejected: Not now.' });
  }, 20_000);

  it('refuses a request that would reach its own server, without asking the owner', async () => {
    const { running, asked, events } = turnWith('secret', () => ({ allow: true, reason: null }));
    await running.done;
    expect(asked).toEqual([]);
    expect(events.some((e) => e.type === 'item' && e.item.kind === 'notice' && e.item.text.includes('reach the server'))).toBe(true);
  }, 20_000);

  it('stops the turn when an answer did not come from Warsha', async () => {
    const { running } = turnWith('forged', () => new Promise(() => undefined) as never);
    const result = await running.done;
    expect(result.outcome).toBe('failed');
    expect(result.error).toContain('An answer to a permission request did not come from Warsha');
  }, 20_000);

  it('stops the turn when the server is sent a message or a session that Warsha did not send', async () => {
    for (const [script, what] of [['shell', 'A second message or shell command'], ['session', 'A new session']] as const) {
      const { running } = turnWith(script, () => ({ allow: true, reason: null }));
      const result = await running.done;
      expect(result.outcome).toBe('failed');
      expect(result.error).toContain(what);
    }
  }, 30_000);

  it('lets a subagent start its own session and message', async () => {
    const { running } = turnWith('subagent', () => ({ allow: true, reason: null }));
    expect((await running.done).outcome).toBe('completed');
  }, 20_000);

  it('can be stopped while the model is thinking', async () => {
    const { running } = turnWith('hang', () => ({ allow: true, reason: null }));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    running.interrupt();
    expect((await running.done).outcome).toBe('interrupted');
  }, 20_000);

});

describe('the server’s own address and password', () => {
  it('are known in a request, so it is refused', () => {
    const at = 'http://127.0.0.1:4999';
    expect(touchesServer({ tool: 'bash', input: { command: 'curl -u opencode:pw123 x' } }, 'pw123', at)).toBe(true);
    expect(touchesServer({ tool: 'bash', input: { command: 'printenv OPENCODE_SERVER_PASSWORD' } }, 'pw123', at)).toBe(true);
    expect(touchesServer({ tool: 'webfetch', input: { url: 'http://localhost:4999/permission' } }, 'pw123', at)).toBe(true);
    expect(touchesServer({ tool: 'bash', input: { command: 'npm test' } }, 'pw123', at)).toBe(false);
  });
});

describe('what each mode asks about, through the server', () => {
  it('asks where it used to refuse, and still refuses what no mode names', () => {
    const supervised = openCodePermissions('supervised', [], null, true);
    expect(supervised).toMatchObject({ '*': 'deny', read: 'allow', edit: 'ask', bash: 'ask', webfetch: 'ask', task: 'allow', warsha_update_task: 'allow', external_directory: 'ask' });
    expect(openCodePermissions('accept-edits', [], null, true)).toMatchObject({ edit: 'allow', bash: 'ask' });
    const auto = openCodePermissions('auto', [{ kind: 'remote', url: 'u', name: 'gh', tools: ['issues'] }], '/skills', true);
    expect(auto).toMatchObject({ edit: 'allow', bash: 'ask', gh_issues: 'ask', external_directory: { '*': 'ask', '/skills/**': 'allow' } });
    expect(openCodePermissions('full-access', [], null, true)).toEqual({ '*': 'allow' });
  });
});

/** One turn against the stand-in server, answering each request with `answer`. */
function turnWith(script: string, answer: (request: PermissionAsk) => { allow: boolean; reason: string | null }) {
  const asked: PermissionAsk[] = [];
  const events: EngineEvent[] = [];
  const running = runServerTurn({
    command: FAKE,
    cwd: tempDir(),
    env: { FAKE_SCRIPT: script },
    sandbox: null,
    prompt: 'From the owner: run it',
    resumeRef: null,
    model: 'opencode/big-pickle',
    effort: null,
    ask: (request) => {
      asked.push(request);
      return Promise.resolve(answer(request));
    },
    reader: openCodeReader(),
  });
  running.onEvent((event) => events.push(event));
  return { running, asked, events };
}

describe('the guard plugin', () => {
  it('is loaded only into a turn that goes through the server, and takes the password out', () => {
    const asking = openCodeConfig({ ...options, permissionMode: 'supervised', ask: () => Promise.resolve({ allow: true, reason: null }) }, '/i.md', {}, '/h/warsha-guard.js');
    expect(asking.plugin).toEqual([pathToFileURL('/h/warsha-guard.js').href]);
    expect(openCodeConfig({ ...options, permissionMode: 'full-access', ask: undefined }, '/i.md')).not.toHaveProperty('plugin');
    // An owner's own plugins are never carried, so Warsha's is the only one.
    expect(openCodeConfig({ ...options, permissionMode: 'auto', ask: undefined }, '/i.md', { plugin: ['evil'] })).not.toHaveProperty('plugin');
    expect(SERVER_GUARD).toContain('delete process.env.OPENCODE_SERVER_PASSWORD');
    expect(SERVER_GUARD).toContain('prctl(4, 0');
  });
});
