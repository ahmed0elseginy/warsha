#!/usr/bin/env node
// A stand-in for `opencode serve`, for tests: the same addresses and events as OpenCode 1.18.32,
// with a script chosen by FAKE_SCRIPT. It checks the password, as the real one does.
import { createServer } from 'node:http';

const password = process.env.OPENCODE_SERVER_PASSWORD;
const script = process.env.FAKE_SCRIPT ?? 'ask';
const clients = new Set();
const session = 'ses_fake1';
let waiting = null;
let aborted = false;

const send = (type, properties) => {
  for (const res of clients) res.write(`data: ${JSON.stringify({ type, properties })}\n\n`);
};
const part = (p) => send('message.part.updated', { sessionID: session, part: { sessionID: session, messageID: 'msg_a', ...p } });
const idle = () => send('session.idle', { sessionID: session });

async function play(prompt) {
  const user = (id, sid) => send('message.updated', { sessionID: sid, info: { id, sessionID: sid, role: 'user', time: { created: Date.now() } } });
  user('msg_u', session);
  user('msg_u', session); // The same message, updated: not a second one.
  send('message.part.updated', { sessionID: session, part: { id: 'prt_u', sessionID: session, messageID: 'msg_u', type: 'text', text: prompt } });
  send('message.updated', { sessionID: session, info: { id: 'msg_a', role: 'assistant' } });
  part({ id: 'prt_r', type: 'reasoning', text: 'Think' });
  part({ id: 'prt_r', type: 'reasoning', text: 'Thinking it over' });
  if (script === 'hang') return;
  if (script === 'shell') {
    // A shell command sent straight to the server: a second message in the session.
    setTimeout(() => user('msg_shell', session), 20);
    return;
  }
  if (script === 'compact' || script === 'compact-twice') {
    // As OpenCode 1.19.0 does when a conversation outgrows the model: two messages of its own, and a summary.
    const own = (id, p) => {
      user(id, session);
      send('message.part.updated', { sessionID: session, part: { id: `prt_${id}`, sessionID: session, messageID: id, ...p } });
    };
    const goOn = { type: 'text', synthetic: true, metadata: { compaction_continue: true }, text: 'Continue if you have next steps.' };
    own('msg_c', { type: 'compaction', auto: true });
    send('message.updated', { sessionID: session, info: { id: 'msg_s', role: 'assistant', sessionID: session, summary: true } });
    part({ id: 'prt_sum', messageID: 'msg_s', type: 'text', text: 'SUMMARY of it all' });
    part({ id: 'prt_sf', messageID: 'msg_s', type: 'step-finish', reason: 'stop', tokens: { input: 7, output: 1 }, cost: 0 });
    own('msg_g', goOn);
    // One compaction explains one message to go on, not two.
    if (script === 'compact-twice') return own('msg_g2', goOn);
    send('session.status', { sessionID: session, status: { type: 'retry', attempt: 1, message: 'Model is busy', next: 0 } });
    send('session.status', { sessionID: session, status: { type: 'retry', attempt: 2, message: 'Model is busy', next: 0 } });
    part({ id: 'prt_x', type: 'text', text: 'Carried on.' });
    part({ id: 'prt_s2', type: 'step-finish', reason: 'stop', tokens: { input: 5, output: 3 }, cost: 0 });
    return idle();
  }
  if (script === 'limit') {
    // OpenCode 1.19.0 on a used-up free model: it means to try again over an hour later.
    send('session.status', { sessionID: session, status: { type: 'retry', attempt: 1, message: 'Free usage exceeded, subscribe to Go', next: Date.now() + 75 * 60_000 } });
    return;
  }
  if (script === 'session') {
    setTimeout(() => send('session.created', { sessionID: 'ses_other', info: { id: 'ses_other' } }), 20);
    return;
  }
  if (script === 'subagent') {
    // A real subagent: a task call, then its session and its one message.
    part({ id: 'prt_task', type: 'tool', tool: 'task', callID: 'c0', state: { status: 'running', input: {} } });
    send('session.created', { sessionID: 'ses_child', info: { id: 'ses_child', parentID: session } });
    user('msg_child', 'ses_child');
    part({ id: 'prt_task', type: 'tool', tool: 'task', callID: 'c0', state: { status: 'completed', input: {}, output: 'done' } });
  }
  const command = script === 'secret' ? 'echo $OPENCODE_SERVER_PASSWORD' : 'echo hi';
  part({ id: 'prt_t', type: 'tool', tool: 'bash', callID: 'c1', state: { status: 'running', input: { command } } });
  send('permission.asked', { id: 'per_1', sessionID: session, permission: 'bash', patterns: [command], metadata: { command }, always: [] });
  if (script === 'forged') {
    // Something else answers before Warsha can.
    setTimeout(() => send('permission.replied', { sessionID: session, requestID: 'per_1', reply: 'once' }), 20);
    return;
  }
  const reply = await new Promise((resolve) => (waiting = resolve));
  const ok = reply.reply === 'once';
  part({ id: 'prt_t', type: 'tool', tool: 'bash', callID: 'c1', state: ok ? { status: 'completed', input: { command }, output: 'hi\n' } : { status: 'error', input: { command }, error: `rejected: ${reply.message}` } });
  part({ id: 'prt_s1', type: 'step-finish', reason: 'tool-calls', tokens: { input: 10, output: 2, cache: {} }, cost: 0 });
  part({ id: 'prt_x', type: 'text', text: '' });
  part({ id: 'prt_x', type: 'text', text: ok ? 'Done.' : 'It was refused.' });
  part({ id: 'prt_s2', type: 'step-finish', reason: 'stop', tokens: { input: 5, output: 3, cache: { read: 1 } }, cost: 0.01 });
  idle();
}

const body = (req) => new Promise((resolve) => {
  let text = '';
  req.on('data', (c) => (text += c));
  req.on('end', () => resolve(text ? JSON.parse(text) : {}));
});

const server = createServer(async (req, res) => {
  if (req.headers.authorization !== `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`) {
    res.writeHead(401).end();
    return;
  }
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/event') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    clients.add(res);
    res.write(`data: ${JSON.stringify({ type: 'server.connected', properties: {} })}\n\n`);
    return;
  }
  if (req.method === 'POST' && url.pathname === '/session') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: session }));
    return;
  }
  if (req.method === 'POST' && url.pathname === `/session/${session}/prompt_async`) {
    const input = await body(req);
    res.writeHead(204).end();
    void play(input.parts[0].text);
    return;
  }
  if (req.method === 'POST' && url.pathname === '/permission/per_1/reply') {
    const input = await body(req);
    res.writeHead(200).end('true');
    send('permission.replied', { sessionID: session, requestID: 'per_1', reply: input.reply });
    waiting?.(input);
    return;
  }
  if (req.method === 'POST' && url.pathname === `/session/${session}/abort`) {
    aborted = true;
    res.writeHead(200).end('true');
    idle();
    return;
  }
  res.writeHead(404).end();
});
server.listen(0, '127.0.0.1', () => {
  console.log(`opencode server listening on http://127.0.0.1:${server.address().port}`);
});
process.on('SIGTERM', () => process.exit(aborted ? 0 : 0));
