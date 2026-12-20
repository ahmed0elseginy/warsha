import { describe, expect, it } from 'vitest';
import { claudeKindOf, claudeSignInEnv, readClaudeStatus } from '../src/engines/claude.js';
import { terminalLaunch } from '../src/engines/terminal.js';
import type { EngineAdapter, TurnOptions } from '../src/engines/types.js';
import { waitFor } from './helpers.js';
import { openWorkshop } from './workshop.js';

const KEY = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';
const TOKEN = 'sk-ant-oat01-abcdefghijklmnopqrstuvwxyz0123456789';

describe('Claude Code sign-in', () => {
  it('tells an API key from a setup token, and refuses anything else', () => {
    expect(claudeKindOf(KEY)).toBe('api-key');
    expect(claudeKindOf(` ${TOKEN}\n`)).toBe('token');
    expect(claudeKindOf('sk-ant-api03-short')).toBeNull();
    expect(claudeKindOf('sk-proj-abcdefghijklmnopqrstuvwxyz')).toBeNull();
    expect(claudeKindOf(`${KEY} rm -rf`)).toBeNull();
  });

  it('gives the engine one variable and empties the other, so the owner’s choice wins', () => {
    expect(claudeSignInEnv(KEY)).toEqual({ ANTHROPIC_API_KEY: KEY, CLAUDE_CODE_OAUTH_TOKEN: '' });
    expect(claudeSignInEnv(TOKEN)).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: TOKEN, ANTHROPIC_API_KEY: '' });
    expect(claudeSignInEnv(null)).toEqual({});
    expect(claudeSignInEnv('not a key at all, but long enough')).toEqual({});
  });

  it('reads `claude auth status --json` as 2.1 prints it', () => {
    expect(readClaudeStatus(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', loginExpiresAt: '2027-01-08T03:28:08.708Z', email: 'x' }))).toEqual({
      state: 'signed-in',
      method: 'subscription',
      expiresAt: '2027-01-08T03:28:08.708Z',
    });
    expect(readClaudeStatus(JSON.stringify({ loggedIn: true, authMethod: 'api_key', loginExpiresAt: null }))).toEqual({ state: 'signed-in', method: 'api-key', expiresAt: null });
    expect(readClaudeStatus(JSON.stringify({ loggedIn: true, authMethod: 'oauth_token' })).method).toBe('token');
    expect(readClaudeStatus(JSON.stringify({ loggedIn: true, authMethod: 'something-new' })).method).toBe('other');
    expect(readClaudeStatus(JSON.stringify({ loggedIn: false, authMethod: 'none', loginExpiresAt: null }))).toEqual({ state: 'signed-out', method: null, expiresAt: null });
    expect(readClaudeStatus('error: unknown command auth').state).toBe('unknown');
  });
});

describe('the sign-in window', () => {
  const argv = ['claude', 'auth', 'login'];

  it('uses the first terminal found on Linux, or the one $TERMINAL names, and keeps the window open', () => {
    const only = (...bins: string[]) => (bin: string) => bins.includes(bin);
    const ptyxis = terminalLaunch('linux', argv, only('ptyxis', 'xterm'));
    expect(ptyxis?.command).toBe('ptyxis');
    expect(ptyxis?.args.slice(0, 4)).toEqual(['--new-window', '--', 'sh', '-c']);
    expect(ptyxis?.args[4]).toContain("'claude' 'auth' 'login'; echo;");
    expect(ptyxis?.args[4]).toContain('read _');
    expect(terminalLaunch('linux', argv, only('ptyxis', 'xterm'), 'xterm')?.command).toBe('xterm');
    expect(terminalLaunch('linux', argv, only())).toBeNull();
  });

  it('quotes the command for the shell, so a path with spaces or quotes stays one word', () => {
    const launch = terminalLaunch('linux', ["/opt/my tools/it's/claude", 'auth', 'login'], () => true);
    expect(launch?.args[launch.args.length - 1]).toContain(`'/opt/my tools/it'\\''s/claude'`);
  });

  it('opens a new console on Windows and Terminal on macOS', () => {
    expect(terminalLaunch('win32', argv, () => false)).toEqual({ command: 'cmd.exe', args: ['/d', '/c', 'start', 'Warsha sign-in', 'cmd.exe', '/k', ...argv] });
    const mac = terminalLaunch('darwin', argv, () => false);
    expect(mac?.command).toBe('osascript');
    expect(mac?.args[1]).toContain(`do script "'claude' 'auth' 'login'`);
  });
});

/** An engine that keeps what each turn was given, and says it is signed in when a key is saved. */
function keyedEngine(seen: TurnOptions[]): EngineAdapter {
  return {
    id: 'keyed',
    name: 'Keyed',
    capabilities: { resume: false, usage: false, permissionRequests: false, sandbox: false, tools: false },
    detect: () => Promise.resolve({ installed: true, version: '1.0', note: null }),
    signIn: {
      kindOf: claudeKindOf,
      login: ['keyed', 'login'],
      status: (saved) => Promise.resolve(saved ? { state: 'signed-in', method: claudeKindOf(saved), expiresAt: null } : { state: 'signed-out', method: null, expiresAt: null }),
    },
    startTurn(options) {
      seen.push(options);
      return { onEvent: () => undefined, interrupt: () => undefined, done: Promise.resolve({ outcome: 'completed', error: null, usage: null }) };
    },
  };
}

describe('a saved sign-in on the node', () => {
  it('is sealed, shown only by its kind, given to the engine for a turn, and forgotten', async () => {
    const seen: TurnOptions[] = [];
    const w = await openWorkshop({ engines: [keyedEngine(seen)] });
    const signIn = () => w.node.core.engines.infoOf('keyed')?.signIn;
    expect(signIn()).toEqual({ state: 'signed-out', method: null, saved: null, expiresAt: null, command: 'keyed login', keys: true });

    expect(w.refuse({ type: 'engine.signin_set', payload: { engine: 'keyed', value: 'sk-proj-abcdefghijklmnopqrstuvwxyz' } })).toBe('bad_key');
    expect(w.refuse({ type: 'engine.signin_set', payload: { engine: 'demo', value: KEY } })).toBe('engine_not_found');

    w.run({ type: 'engine.signin_set', payload: { engine: 'keyed', value: ` ${TOKEN} ` } });
    await waitFor(() => signIn()?.saved === 'token', 'the saved token to show');
    expect(signIn()).toMatchObject({ state: 'signed-in', method: 'token', saved: 'token', expiresAt: null });
    // The value is in the sealed store, and in nothing a device can read.
    expect(JSON.stringify(w.node.core.engines.snapshot())).not.toContain(TOKEN);
    expect(JSON.stringify(w.node.core.nodeState())).not.toContain(TOKEN);

    const agentId = w.addAgent('Kalb', 'backend', null, { engine: 'keyed' });
    w.run({ type: 'message.send', payload: { projectId: w.projectId, agentId, body: 'hello' } });
    await waitFor(() => seen.length === 1, 'the turn to start');
    expect(seen[0]?.signIn).toBe(TOKEN);

    w.run({ type: 'engine.signin_set', payload: { engine: 'keyed', value: null } });
    await waitFor(() => signIn()?.saved === null, 'the token to be forgotten');
    expect(signIn()?.state).toBe('signed-out');
    await w.settled();
    w.run({ type: 'message.send', payload: { projectId: w.projectId, agentId, body: 'again' } });
    await waitFor(() => seen.length === 2, 'the second turn to start');
    expect(seen[1]?.signIn).toBeNull();
  });

  it('refuses to open a sign-in for an engine it cannot sign in', async () => {
    const w = await openWorkshop();
    expect(w.refuse({ type: 'engine.signin_open', payload: { engine: 'demo' } })).toBe('engine_not_found');
  });
});
