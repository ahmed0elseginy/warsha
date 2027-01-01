import type { ThreadItemRecord } from '@warsha/contracts';
import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import { stepsLine, turnsOf } from '../src/chatTurns.js';
import { isErrorLine, problemOf } from '../src/engineErrors.js';

const at = '2026-12-19T10:00:00.000Z';
const rec = (seq: number, turnId: string, item: ThreadItemRecord['item']): ThreadItemRecord => ({ seq, turnId, at, item });
const t = ((key: string, options?: { n?: number }) => `${key.split('.')[1]}:${options?.n}`) as unknown as TFunction;

describe('chat turns', () => {
  it('groups a turn’s lines into one reply, with its tool calls and their results', () => {
    const turns = turnsOf([
      rec(1, 'a', { kind: 'tool_call', callId: 'c1', tool: 'Read', input: '{"file_path":"a.ts"}' }),
      rec(2, 'a', { kind: 'tool_result', callId: 'c1', ok: true, output: '' }),
      rec(3, 'a', { kind: 'tool_call', callId: 'c2', tool: 'Bash', input: '{"command":"npm test"}' }),
      rec(4, 'a', { kind: 'tool_result', callId: 'c2', ok: false, output: 'boom' }),
      rec(5, 'a', { kind: 'text', text: 'Done.' }),
      rec(6, 'b', { kind: 'notice', text: 'Login expired · Run /login' }),
    ]);
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({ seq: 1, texts: ['Done.'], calls: [{ tool: 'Read', ok: true }, { tool: 'Bash', ok: false }] });
    // An engine's own error is explained by the card, not repeated as a reply.
    expect(turns[1]).toMatchObject({ texts: [], notices: [] });
    expect(stepsLine(turns[0]?.calls ?? [], t)).toBe('steps_read:1 · steps_run:1');
  });

  it('keeps an agent’s reply that only mentions an error, and hides the engine’s own error lines', () => {
    const turns = turnsOf([
      rec(1, 'a', { kind: 'text', text: 'Done, I added rate limiting to the login route. A wrong key now gets a 401.' }),
      rec(2, 'b', { kind: 'text', text: 'Login expired · Please run /login' }),
    ]);
    expect(turns[0]?.texts).toHaveLength(1);
    expect(turns[1]?.texts).toEqual([]);
    expect(isErrorLine('API Error: 429 rate limit', 'text')).toBe(true);
    expect(isErrorLine('fetch failed', 'notice')).toBe(true);
  });

  it('tells the errors an owner can fix apart from anything else', () => {
    expect(problemOf('Login expired · Run /login to sign in again')).toBe('signin');
    expect(problemOf('Invalid API key · Please run /login')).toBe('signin');
    expect(problemOf("You've hit your usage limit")).toBe('limit');
    expect(problemOf('Free usage exceeded, subscribe to Go. OpenCode would try again at about 18:57, but the limit may last longer.')).toBe('limit');
    expect(problemOf('getaddrinfo ENOTFOUND api.anthropic.com')).toBe('network');
    expect(problemOf('The demo engine was told to fail.')).toBeNull();
  });
});
