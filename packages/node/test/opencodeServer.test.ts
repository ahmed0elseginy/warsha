import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { afterAll, describe, expect, it } from 'vitest';
import { asksThroughServer, openCodeConfig, openCodePermissions, openCodeReader, SERVER_GUARD, windowsConfig } from '../src/engines/opencode.js';
import { runServerTurn, touchesServer } from '../src/engines/opencodeServer.js';
import type { EngineEvent, PermissionAsk } from '../src/engines/types.js';
import { options, tempDir } from './helpers.js';

const FAKE = fakeOpencode();

/** The stand-in server. Windows cannot start a script as a program, so there it is behind a `.cmd` file, as npm installs OpenCode. */
function fakeOpencode(): string {
  const script = join(import.meta.dirname, 'fakeOpencode.mjs');
  if (process.platform !== 'win32') return script;
  // For the whole file, not one test.
  const dir = mkdtempSync(join(tmpdir(), 'warsha-fake-opencode-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  copyFileSync(script, join(dir, 'fakeOpencode.mjs'));
  writeFileSync(join(dir, 'fake-opencode.cmd'), '@"%~dp0\\node.exe" "%~dp0\\fakeOpencode.mjs" %*\r\n');
  process.env.PATH = `${dir};${process.env.PATH ?? ''}`;
  return 'fake-opencode';
}

describe('OpenCode through its server', () => {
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

  it('goes on through OpenCode shortening a long conversation, and says when it waits for the model', async () => {
    const { running, events } = turnWith('compact', () => ({ allow: true, reason: null }));
    const result = await running.done;
    expect(result).toMatchObject({ outcome: 'completed', usage: { inputTokens: 12, outputTokens: 4 } });
    const items = events.flatMap((e) => (e.type === 'item' ? [e.item] : []));
    // The summary is OpenCode's own, not a reply, and a repeated wait is said once.
    expect(items.flatMap((i) => (i.kind === 'text' ? [i.text] : []))).toEqual(['Carried on.']);
    expect(items.flatMap((i) => (i.kind === 'notice' ? [i.text] : []))).toEqual([expect.stringContaining('grew long'), expect.stringContaining('Model is busy')]);
  }, 20_000);

  it('ends the turn when OpenCode would wait long at a limit, and promises no reset time', async () => {
    const { running } = turnWith('limit', () => ({ allow: true, reason: null }));
    const result = await running.done;
    expect(result.outcome).toBe('failed');
    expect(result.error).toMatch(/^Free usage exceeded, subscribe to Go\. OpenCode would try again (at|on .+ at) about \d\d:\d\d, but the limit may last longer\./);
  }, 20_000);

  it('runs Full access through the server too, for the reply as it is written', () => {
    const ask = () => Promise.resolve({ allow: true, reason: null });
    expect(asksThroughServer({ ...options, permissionMode: 'full-access', ask })).toBe(true);
    expect(asksThroughServer({ ...options, permissionMode: 'full-access', ask: undefined })).toBe(false);
  });

  it('still stops a message that only looks like OpenCode going on', async () => {
    const { running } = turnWith('compact-twice', () => ({ allow: true, reason: null }));
    const result = await running.done;
    expect(result.outcome).toBe('failed');
    expect(result.error).toContain('A second message or shell command');
  }, 20_000);

  it('lets a subagent start its own session and message', async () => {
    const { running } = turnWith('subagent', () => ({ allow: true, reason: null }));
    expect((await running.done).outcome).toBe('completed');
  }, 20_000);

  it('ends the turn even when its guard folder cannot be removed', async () => {
    // As in the installed app on Windows, whose Node.js would not delete the read-only file in it.
    const { running } = turnWith('ask', () => ({ allow: true, reason: null }), 'no\0folder');
    const result = await running.done;
    // On Linux the turn is refused before it starts: the stand-in does not hide its environment.
    expect(result.outcome).toBe(process.platform === 'linux' ? 'failed' : 'completed');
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
function turnWith(script: string, answer: (request: PermissionAsk) => { allow: boolean; reason: string | null }, guardDir: string | null = null) {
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
    guardDir,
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

  it('gives the agent’s commands the owner’s own settings folder back', () => {
    const env: Record<string, string> = { XDG_CONFIG_HOME: 'agent', WARSHA_OWN_CONFIG_HOME: 'mine', OPENCODE_SERVER_PASSWORD: 'p' };
    const code = SERVER_GUARD.slice(0, SERVER_GUARD.indexOf('export const'));
    const run = (process: object): unknown => runInNewContext(code, { process });
    run({ env, platform: 'win32' });
    expect(env).toEqual({ XDG_CONFIG_HOME: 'mine' });
    const unset: Record<string, string> = { XDG_CONFIG_HOME: 'agent', WARSHA_OWN_CONFIG_HOME: '' };
    run({ env: unset, platform: 'win32' });
    expect(unset).toEqual({});
  });
});

describe.runIf(process.platform === 'win32')('the settings folder on Windows', () => {
  it('leaves the owner’s plugins and tool servers out, clears what a turn left, and borrows the plugin support', () => {
    const base = mkdtempSync(join(tmpdir(), 'warsha-test-'));
    const owners = join(base, 'owner');
    mkdirSync(join(owners, 'node_modules', 'thing'), { recursive: true });
    mkdirSync(join(owners, 'plugins'));
    writeFileSync(join(owners, 'plugins', 'memory.js'), '');
    writeFileSync(join(owners, 'opencode.json'), '{"plugin":["./plugins/memory.js"]}');
    writeFileSync(join(owners, 'package.json'), '{}');
    const home = join(base, 'agents', 'p1', 'a1');
    const dir = join(windowsConfig(home, owners), 'opencode');
    expect(readdirSync(dir).sort()).toEqual(['node_modules', 'package.json']);
    expect(existsSync(join(dir, 'node_modules', 'thing'))).toBe(true);
    // What a turn leaves behind does not shape the next one, and the owner's folder is never cleared through the link.
    writeFileSync(join(dir, 'opencode.json'), '{"permission":{"*":"allow"}}');
    mkdirSync(join(dir, 'plugins'));
    expect(join(windowsConfig(home, owners), 'opencode')).toBe(dir);
    expect(readdirSync(dir).sort()).toEqual(['node_modules', 'package.json']);
    expect(existsSync(join(owners, 'node_modules', 'thing'))).toBe(true);
    rmSync(base, { recursive: true, force: true });
    expect(existsSync(base)).toBe(false);
  });
});
