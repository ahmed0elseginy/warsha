import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_LIMITS, parseCommand, type Limits } from '@warsha/contracts';
import { describe, expect, it } from 'vitest';
import { runLineProcess } from '../src/engines/process.js';
import { confine, confinedEnv, detectSandbox } from '../src/sandbox.js';
import { tempDir, waitFor } from './helpers.js';
import { openWorkshop, type Workshop } from './workshop.js';

const sandbox = await detectSandbox();

const agentNamed = (w: Workshop, name: string) => {
  const found = w.state().agents.find((a) => a.name === name);
  if (!found) throw new Error(`no agent ${name}`);
  return found;
};
const setLimits = (w: Workshop, change: Partial<Limits>) =>
  w.run({ type: 'limits.set', payload: { projectId: w.projectId, limits: { ...w.state().limits, ...change } } });
const say = (w: Workshop, agentId: string, body: string) => w.run({ type: 'message.send', payload: { projectId: w.projectId, agentId, body } });
const turnsOf = (w: Workshop, agentId: string) => w.state().threads.filter((t) => t.agentId === agentId).reduce((n, t) => n + t.turns, 0);

/** Runs a small Node.js program and returns the one JSON line it prints. */
async function runProgram(code: string, cwd: string, policy: Parameters<typeof runLineProcess>[0]['sandbox']): Promise<Record<string, unknown>> {
  let seen: Record<string, unknown> = {};
  const turn = runLineProcess({
    command: process.execPath,
    args: ['-e', code],
    cwd,
    stdin: '',
    sandbox: policy,
    onLine(line) {
      seen = line as Record<string, unknown>;
      return { outcome: 'completed', error: null, usage: null };
    },
  });
  await turn.done;
  return seen;
}

const PROBE = `
const fs = require('node:fs');
const tryIt = (f) => { try { f(); return 'ok'; } catch (e) { return e.code ?? String(e); } };
const [inside, outside, secret] = JSON.parse(process.argv[1] ?? '[]');
console.log(JSON.stringify({
  writeInside: tryIt(() => fs.writeFileSync(inside + '/made.txt', 'x')),
  writeOutside: tryIt(() => fs.writeFileSync(outside + '/made.txt', 'x')),
  readOutside: tryIt(() => fs.readFileSync(outside + '/README.md', 'utf8')),
  readSecret: tryIt(() => fs.readFileSync(secret + '/key', 'utf8')),
  readNested: tryIt(() => fs.readFileSync(outside + '/secret/key', 'utf8')),
  token: process.env.GH_TOKEN ?? null,
}));
`;

describe('the sandbox (stage 7)', () => {
  it('builds one read-only view of the system with only the listed places writable', () => {
    const work = tempDir();
    const hidden = tempDir();
    const { command, args } = confine('engine', ['--flag'], work, { writable: [work], hidden: [hidden], readable: [] });
    expect(command).toBe('bwrap');
    expect(args.slice(0, 3)).toEqual(['--ro-bind', '/', '/']);
    expect(args.join(' ')).toContain(`--tmpfs ${hidden}`);
    expect(args.join(' ')).toContain(`--bind ${work} ${work}`);
    // The writable place is mounted after what is hidden, so it wins.
    expect(args.indexOf(`--bind`)).toBeGreaterThan(args.indexOf(hidden));
    expect(args).not.toContain('--new-session');
    expect(args.slice(-3)).toEqual(['--', 'engine', '--flag']);
  });

  it('takes credentials out of the environment', () => {
    const env = confinedEnv({
      PATH: '/usr/bin',
      HOME: '/h',
      GH_TOKEN: 'x',
      SSH_AUTH_SOCK: '/s',
      AWS_SECRET_ACCESS_KEY: 'y',
      STRIPE_SECRET: 'z',
      DB_PASSWORD: 'p',
      OPENAI_API_KEY: 'k',
      ANTHROPIC_API_KEY: 'engine',
    });
    // The engine keeps its own sign-in; every other secret goes.
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/h', ANTHROPIC_API_KEY: 'engine' });
  });

  it.skipIf(!sandbox.available)('lets a confined program write in its folder only, and hides what it must not read', async () => {
    const root = tempDir();
    const work = join(root, 'work');
    const project = join(root, 'project');
    const secret = join(root, 'secret');
    for (const dir of [work, project, secret]) mkdirSync(dir);
    writeFileSync(join(project, 'README.md'), '# Shop');
    writeFileSync(join(secret, 'key'), 'top secret');
    // The secret sits inside a readable folder, and stays hidden all the same.
    mkdirSync(join(project, 'secret'));
    writeFileSync(join(project, 'secret', 'key'), 'top secret');
    const policy = { writable: [work], hidden: [secret, join(project, 'secret')], readable: [project] };
    const code = PROBE.replace("process.argv[1] ?? '[]'", JSON.stringify(JSON.stringify([work, project, secret])));
    process.env.GH_TOKEN = 'a-token';
    try {
      const seen = await runProgram(code, work, policy);
      expect(seen).toEqual({ writeInside: 'ok', writeOutside: 'EROFS', readOutside: 'ok', readSecret: 'ENOENT', readNested: 'ENOENT', token: null });
      expect(readFileSync(join(secret, 'key'), 'utf8')).toBe('top secret');
    } finally {
      delete process.env.GH_TOKEN;
    }
  });

  it.skipIf(!sandbox.available)('stops a confined program even in its first instant, leaving nothing running', async () => {
    const work = tempDir();
    const turn = runLineProcess({
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      cwd: work,
      stdin: '',
      sandbox: { writable: [work], hidden: [], readable: [] },
      onLine: () => undefined,
    });
    turn.interrupt();
    const started = Date.now();
    expect((await turn.done).outcome).toBe('interrupted');
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it.skipIf(!sandbox.available)('runs agents confined by default and says so on the thread', async () => {
    const w = await openWorkshop({ staffed: true });
    w.run({ type: 'task.create', payload: { projectId: w.projectId, title: 'Add a page', description: '', start: true } });
    await w.settled();
    expect(w.state().tasks[0]?.stage).toBe('review');
    expect(w.state().threads.every((t) => t.sandbox === 'files')).toBe(true);
    // The agent wrote in its task folder; the project's own checkout is untouched.
    expect(w.state().tasks[0]?.workspace.path).toBeTruthy();
  });

  it('runs without confinement when the project turns it off, and records that', async () => {
    const w = await openWorkshop();
    const agentId = w.addAgent('Naml', 'backend', 'build');
    setLimits(w, { sandbox: false });
    say(w, agentId, 'Hello');
    await w.settled();
    expect(w.state().threads[0]).toMatchObject({ lastOutcome: 'completed', sandbox: 'none' });
  });
});

describe('token caps and the breaker (stage 7)', () => {
  it('starts every project with no token caps, a 30 minute turn limit and the sandbox on', async () => {
    const w = await openWorkshop();
    expect(w.state().limits).toEqual(DEFAULT_LIMITS);
    expect(DEFAULT_LIMITS).toMatchObject({ agentTokensPerDay: null, turnMinutes: 30, maxFailures: 3, sandbox: true });
  });

  it('holds an agent that reached its daily cap, and a person can let it carry on for the day', async () => {
    const w = await openWorkshop();
    const agentId = w.addAgent('Naml', 'backend', 'build');
    setLimits(w, { agentTokensPerDay: 1000 });
    say(w, agentId, 'x'.repeat(1200));
    await w.settled();

    expect(agentNamed(w, 'Naml').spent.tokens).toBeGreaterThanOrEqual(1200);
    expect(agentNamed(w, 'Naml')).toMatchObject({ status: 'waiting', hold: { reason: 'agent-tokens' } });

    say(w, agentId, 'Another job');
    await w.settled();
    expect(turnsOf(w, agentId)).toBe(1);

    w.run({ type: 'agent.release', payload: { projectId: w.projectId, agentId } });
    await w.settled();
    expect(turnsOf(w, agentId)).toBe(2);
    // Released for today: the cap does not hold it again until tomorrow.
    expect(agentNamed(w, 'Naml')).toMatchObject({ hold: null, status: 'idle' });
  });

  it('lets a held agent go by itself when the cap is raised', async () => {
    const w = await openWorkshop();
    const agentId = w.addAgent('Naml', 'backend', 'build');
    setLimits(w, { agentTokensPerDay: 1000 });
    say(w, agentId, 'x'.repeat(1200));
    await w.settled();
    expect(agentNamed(w, 'Naml').hold?.reason).toBe('agent-tokens');

    setLimits(w, { agentTokensPerDay: 100_000 });
    await w.settled();
    expect(agentNamed(w, 'Naml').hold).toBeNull();
  });

  it('holds every agent once the project as a whole reaches its cap', async () => {
    const w = await openWorkshop();
    const naml = w.addAgent('Naml', 'backend', 'build');
    const fil = w.addAgent('Fil', 'docs', 'docs');
    setLimits(w, { projectTokensPerDay: 1000 });
    say(w, naml, 'x'.repeat(1200));
    await w.settled();
    expect(agentNamed(w, 'Fil').hold?.reason).toBe('project-tokens');
    say(w, fil, 'Write the docs');
    await w.settled();
    expect(turnsOf(w, fil)).toBe(0);
  });

  it('holds an agent after failed turns in a row until a person releases it', async () => {
    const w = await openWorkshop();
    const agentId = w.addAgent('Naml', 'backend', 'build');
    setLimits(w, { maxFailures: 2 });
    say(w, agentId, '[demo:fail]');
    await w.settled();
    expect(agentNamed(w, 'Naml')).toMatchObject({ failures: 1, hold: null });
    say(w, agentId, '[demo:fail]');
    await w.settled();
    expect(agentNamed(w, 'Naml')).toMatchObject({ failures: 2, hold: { reason: 'failures' } });

    // Unlike a token hold, this one never lifts by itself.
    say(w, agentId, 'Try once more');
    await w.settled();
    expect(turnsOf(w, agentId)).toBe(2);

    w.run({ type: 'agent.release', payload: { projectId: w.projectId, agentId } });
    await w.settled();
    expect(agentNamed(w, 'Naml')).toMatchObject({ failures: 0, hold: null, status: 'idle' });
    expect(turnsOf(w, agentId)).toBe(3);
    expect(w.refuse({ type: 'agent.release', payload: { projectId: w.projectId, agentId } })).toBe('not_held');
  });

  it('holds a task that agents keep sending back, until a person releases it', async () => {
    const w = await openWorkshop({ staffed: true });
    setLimits(w, { maxSendBacks: 1 });
    const { taskId } = w.run({
      type: 'task.create',
      payload: { projectId: w.projectId, title: 'Add a greeting', description: '[demo:sendback:build@test]', start: true },
    });
    await w.settled();
    const held = w.state().tasks[0];
    expect(held).toMatchObject({ stage: 'build', sendBacks: 1, assigneeId: null });
    expect(held?.hold?.detail).toContain('sent T-1 back 1 times');

    w.run({ type: 'task.release', payload: { projectId: w.projectId, taskId } });
    await w.settled();
    expect(w.state().tasks[0]).toMatchObject({ stage: 'review', hold: null, sendBacks: 0 });
  });

  it('stops a turn that runs past the time limit and counts it as failed', async () => {
    const w = await openWorkshop({ minuteMs: 100 });
    const agentId = w.addAgent('Naml', 'backend', 'build');
    setLimits(w, { turnMinutes: 1 });
    say(w, agentId, '[demo:hang]');
    await waitFor(() => w.state().threads[0]?.lastOutcome === 'failed', 'the turn to be stopped', 10_000);
    expect(w.state().threads[0]?.lastError).toBe('Stopped after 1 minute, the time limit for one turn.');
    expect(agentNamed(w, 'Naml')).toMatchObject({ status: 'failed', failures: 1 });
  });

  it('refuses limits outside their bounds', () => {
    // The API parses every command with the contract before the node sees it.
    for (const bad of [{ turnMinutes: 0 }, { maxFailures: 0 }, { agentTokensPerDay: 10 }, { turnMinutes: 1.5 }]) {
      const parsed = parseCommand({ type: 'limits.set', payload: { projectId: 'p', limits: { ...DEFAULT_LIMITS, ...bad } } });
      expect(parsed.ok, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('approval requests in plain words', () => {
  it('shows a file change as its path in the task folder and the start of its content', async () => {
    const { describeRequest } = await import('../src/runtime.js');
    expect(describeRequest({ file_path: '/w/T-1/index.html', content: '<h1>Hi</h1>' }, '/w/T-1')).toBe('index.html\n\n<h1>Hi</h1>');
    expect(describeRequest({ file_path: '/w/T-1/a.css', old_string: 'red', new_string: 'blue' }, '/w/T-1')).toBe('a.css\n\n- red\n+ blue');
    expect(describeRequest({ file_path: '/etc/hosts', content: 'x' }, '/w/T-1')).toBe('/etc/hosts\n\nx');
  });
});

describe('stopping the node', () => {
  it('stops even while a request is still open, such as an engine waiting for an approval', async () => {
    const { connect } = await import('node:net');
    const w = await openWorkshop();
    const socket = connect(w.node.port, '127.0.0.1');
    await new Promise<void>((done) => socket.on('connect', done));
    // A request that has begun and not finished, as a tool call waiting on a person is.
    socket.write('POST /tools HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 100\r\n\r\n{');
    await new Promise((done) => setTimeout(done, 100));
    const started = Date.now();
    await w.node.stop();
    expect(Date.now() - started).toBeLessThan(2000);
    socket.destroy();
  });
});
