#!/usr/bin/env node
/**
 * A stand-in engine with no AI in it. It reads a prompt, does a small scripted piece of
 * real work (writes a file, calls the node's tools) and reports like an engine does. Tests
 * use it as the fake CLI, and the "Demo" engine in the interface runs it so the workshop
 * can be tried without spending tokens.
 *
 * Directives in the prompt change what it does: [demo:fail], [demo:signout], [demo:markdown], [demo:hang], [demo:ask],
 * [demo:sendback:<stage>], [demo:message:<agent>], [demo:noreport]. Ending one with
 * @<stage>, as in [demo:ask@planning], limits it to the agent at that stage. [demo:ask] and
 * [demo:sendback] act only on an agent's first turn in a thread, so they cannot loop.
 */
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const env = process.env;
const fast = env.WARSHA_DEMO_FAST === '1';
const role = env.WARSHA_DEMO_ROLE ?? 'general';
const taskKey = env.WARSHA_DEMO_TASK ?? '';
const stage = env.WARSHA_DEMO_STAGE ?? '';
const toolUrl = env.WARSHA_TOOL_URL ?? '';
const token = env.WARSHA_AGENT_TOKEN ?? '';

function emit(line: unknown): void {
  process.stdout.write(`${JSON.stringify(line)}\n`);
}
/** Says a line as an engine does: word by word while it is written, then whole. */
async function say(text: string): Promise<void> {
  if (!fast) {
    for (const word of text.match(/\S+\s*/g) ?? []) {
      emit({ type: 'typing', add: word });
      await new Promise((resolve) => setTimeout(resolve, 45));
    }
  }
  emit({ type: 'item', item: { kind: 'text', text } });
}
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, fast ? 0 : ms));

async function readStdin(): Promise<string> {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) text += chunk as string;
  return text;
}

let calls = 0;
async function callTool(name: string, args: Record<string, unknown>): Promise<string> {
  calls += 1;
  const callId = `call-${calls}`;
  emit({ type: 'item', item: { kind: 'tool_call', callId, tool: `warsha.${name}`, input: JSON.stringify(args) } });
  const response = await fetch(toolUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: calls, method: 'tools/call', params: { name, arguments: args } }),
  });
  const body = (await response.json()) as {
    result?: { content?: { text?: string }[]; isError?: boolean };
    error?: { message?: string };
  };
  const text = body.result?.content?.[0]?.text ?? body.error?.message ?? `HTTP ${response.status}`;
  const ok = response.ok && !body.error && body.result?.isError !== true;
  emit({ type: 'item', item: { kind: 'tool_result', callId, ok, output: text } });
  if (!ok) throw new Error(`${name} failed: ${text}`);
  return text;
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(130));

async function main(): Promise<void> {
  const prompt = await readStdin();
  emit({ type: 'session', ref: env.WARSHA_DEMO_RESUME || `demo-${randomUUID()}` });
  const firstTurn = !env.WARSHA_DEMO_RESUME;
  const find = (directive: string): RegExpExecArray | null => {
    const pattern = new RegExp(`\\[demo:${directive}(?::([^\\]@]+))?(?:@([a-z0-9-]+))?\\]`, 'g');
    for (let match = pattern.exec(prompt); match; match = pattern.exec(prompt)) {
      if (match[2] === undefined || match[2] === stage) return match;
    }
    return null;
  };
  const has = (directive: string): boolean => find(directive) !== null;
  const argument = (directive: string): string => find(directive)?.[1] ?? '';
  const usage = { inputTokens: prompt.length, outputTokens: 40, costUsd: 0 };

  if (has('fail')) {
    await say('Starting, but this will not end well.');
    emit({ type: 'result', outcome: 'failed', error: 'The demo engine was told to fail.', usage });
    return;
  }
  if (has('signout')) {
    // What Claude Code reports when its sign-in has run out, to try the workshop's fix-it card.
    const text = 'Login expired · Run /login to sign in again';
    emit({ type: 'item', item: { kind: 'notice', text } });
    emit({ type: 'result', outcome: 'failed', error: text, usage: null });
    return;
  }
  if (has('markdown')) {
    // A reply that uses the Markdown agents write, to see how the app shows it.
    await say(
      [
        '## Plan for the login page',
        'Three steps, **smallest first**. See [the guide](https://example.com/guide) and `src/auth.ts`.',
        '1. Add the form\n2. Check the input\n   - email\n   - password\n3. Send it',
        '> Nothing is stored until the owner approves.',
        '| File | Change |\n|---|:-:|\n| `login.tsx` | new |\n| `auth.ts` | ~~old~~ edited |',
        '- [x] read the issue\n- [ ] write the tests',
        '```ts\nexport function check(email: string): boolean {\n  return email.includes("@");\n}\n```',
      ].join('\n\n'),
    );
    emit({ type: 'result', outcome: 'completed', error: null, usage });
    return;
  }
  if (has('hang')) {
    await say('Working on something long.');
    await new Promise((resolve) => setTimeout(resolve, 120_000));
  }
  await pause(700);

  if (taskKey !== '' && stage === '') {
    await say(`${taskKey} has moved on from my station, so I can only talk about it. The file I wrote is warsha-demo/${taskKey}.md in its folder.`);
  } else if (taskKey !== '') {
    await say(`Reading ${taskKey} at the ${stage} station.`);
    await pause(900);
    if (has('ask') && firstTurn) {
      await callTool('ask_human', { question: 'Which colour should the button be?', options: ['Green', 'Blue'] });
      await say('I asked the owner and will wait for the answer.');
      emit({ type: 'result', outcome: 'completed', error: null, usage });
      return;
    }
    if (has('message')) {
      await callTool('send_message', { to: argument('message'), body: `A note about ${taskKey} from the ${stage} station.` });
    }
    const file = join('warsha-demo', `${taskKey}.md`);
    emit({ type: 'item', item: { kind: 'tool_call', callId: 'write-1', tool: 'Write', input: JSON.stringify({ file }) } });
    mkdirSync('warsha-demo', { recursive: true });
    appendFileSync(file, `- ${stage}: handled by the demo engine\n`);
    emit({ type: 'item', item: { kind: 'tool_result', callId: 'write-1', ok: true, output: `Wrote ${file}` } });
    await pause(900);
    if (has('sendback') && firstTurn) {
      await callTool('update_task', { outcome: 'send_back', to_stage: argument('sendback'), note: 'The demo engine found a problem.' });
      await say('Sent the task back.');
    } else if (!has('noreport')) {
      await callTool('update_task', { outcome: 'done', note: `The ${stage} step is finished.` });
      await say('My part is done.');
    } else {
      await say('I worked, but did not report.');
    }
  } else if (role === 'lead') {
    const body = prompt.split(/\n?From [^\n]*:\n/).at(-1)?.trim() ?? prompt.trim();
    const title = (body.split('\n')[0] ?? 'New task').slice(0, 120);
    await say('Turning that into a task.');
    await pause(600);
    const created = await callTool('create_task', { title, description: body, start: true });
    await say(created);
  } else {
    await say('Noted. Give me a task and I will work on it at my station.');
  }
  emit({ type: 'result', outcome: 'completed', error: null, usage });
}

main().catch((error: unknown) => {
  emit({ type: 'result', outcome: 'failed', error: error instanceof Error ? error.message : String(error), usage: null });
});
