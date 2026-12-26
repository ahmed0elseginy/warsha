import { writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeArgs } from '../src/engines/claude.js';
import { codexArgs } from '../src/engines/codex.js';
import { openCodeConfig, openCodePermissions } from '../src/engines/opencode.js';
import type { ExtraServer, TurnOptions } from '../src/engines/types.js';
import { engineName, joinCommand, maskCommand, probeLocal, splitCommand } from '../src/toolServers.js';
import { onCleanup, tempDir } from './helpers.js';
import { openWorkshop } from './workshop.js';

const KEY = 'figma_key_0123456789';
const TOOLS = [{ name: 'query', description: 'Run a read-only query', inputSchema: { type: 'object' } }, { name: 'list_tables', inputSchema: { type: 'object' } }];

/** A remote tool server on this computer that records what reached it. */
async function remoteStandIn(options: { redirect?: boolean } = {}) {
  const seen: { method: string; auth: string | undefined; session: string | undefined; body: string }[] = [];
  const server: Server = createServer((req: IncomingMessage, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ method: req.method ?? '', auth: req.headers.authorization, session: req.headers['mcp-session-id'] as string | undefined, body });
      if (options.redirect) {
        res.writeHead(307, { location: 'https://elsewhere.example.test/mcp' }).end();
        return;
      }
      if (req.headers.authorization !== `Bearer ${KEY}`) {
        res.writeHead(401).end();
        return;
      }
      const message = JSON.parse(body || '{}') as { id?: number; method?: string };
      if (message.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      const result = message.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'stand-in', version: '1' } } : { tools: TOOLS };
      // Answered as a stream of events, as many remote servers do.
      res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 'session-1' });
      res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onCleanup(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, seen };
}

/** A local tool server: a short script speaking MCP over stdin and stdout. */
function localStandIn(): string {
  const file = join(tempDir(), 'server.mjs');
  writeFileSync(
    file,
    `import { createInterface } from 'node:readline';
const tools = ${JSON.stringify(TOOLS)};
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  const result = m.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'local', version: '1' } } : { tools };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n');
});
`,
  );
  return file;
}

describe('tool servers (stage 14)', () => {
  it('splits a command line without a shell, and names servers for engines', () => {
    expect(splitCommand(`npx -y @modelcontextprotocol/server-postgres 'postgres://localhost/shop dev' "a\\"b" $HOME;ls`)).toEqual({
      argv: ['npx', '-y', '@modelcontextprotocol/server-postgres', 'postgres://localhost/shop dev', 'a"b', '$HOME;ls'],
    });
    expect(splitCommand('npx "open')).toEqual({ problem: 'A quote is not closed.' });
    expect(splitCommand('   ')).toHaveProperty('problem');
    expect(joinCommand(['npx', 'a b', "it's"])).toBe(`npx 'a b' 'it'\\''s'`);
    const taken = new Set(['warsha']);
    expect([engineName('Postgres, read only', taken), engineName('Warsha', taken), engineName('Postgres read only', taken), engineName('🙂', taken)]).toEqual([
      'postgres_read_only',
      'warsha_2',
      'postgres_read_only_2',
      'tools',
    ]);
  });

  it('masks the secrets of a command for devices, and keeps the real one sealed', async () => {
    expect(maskCommand(['npx', '-y', '@modelcontextprotocol/server-postgres', 'postgres://shop:p@ss:w0rd@localhost/shop', '-H', 'Authorization: Bearer abc123', '--api-key', 'k777', '--token=tok999', '--port', '5432'])).toEqual({
      shown: ['npx', '-y', '@modelcontextprotocol/server-postgres', '•••', '•••', '•••', '•••', '•••', '•••', '•••', '•••'],
      secrets: ['postgres://shop:p@ss:w0rd@localhost/shop', 'Authorization: Bearer abc123', '--api-key', 'k777', '--token=tok999', '--port', '5432'],
    });
    // A Windows path keeps its backslashes, and a program under Program Files is still shown.
    expect(splitCommand('C:\\tools\\srv.exe "C:\\Program Files\\x\\y.js" --name "a \\"b\\""', true)).toEqual({ argv: ['C:\\tools\\srv.exe', 'C:\\Program Files\\x\\y.js', '--name', 'a "b"'] });
    expect(splitCommand('a\\ b "c\\"d"', false)).toEqual({ argv: ['a b', 'c"d'] });
    expect(maskCommand(['C:\\Program Files (x86)\\nodejs\\node.exe', 'server.js', 'secret']).shown).toEqual(['C:\\Program Files (x86)\\nodejs\\node.exe', 'server.js', '•••']);
    expect(maskCommand(['uvx', 'mcp-server-git', '--repository', '/home/me/repo']).shown).toEqual(['uvx', 'mcp-server-git', '•••', '•••']);
    expect(maskCommand(['npx', '--token', 'abc123def', 'server']).shown).toEqual(['npx', '•••', '•••', '•••']);
    expect(maskCommand(['mysql-mcp', '-psecret1', '-p', 'secret2']).shown).toEqual(['mysql-mcp', '•••', '•••', '•••']);
    expect(maskCommand(['node', 'server.js', 'extra']).shown).toEqual(['node', 'server.js', '•••']);
    expect(maskCommand(['ssh', '-i', '/home/me/.ssh/id_ed25519', 'host']).shown).toEqual(['ssh', '•••', '•••', '•••']);

    const w = await openWorkshop();
    const naml = w.addAgent('Naml', 'backend', null);
    const operator = { id: 'test-operator', scope: 'operate' } as const;
    // Inline: a sandboxed server sees /tmp as an empty folder, so a script file there would not start.
    const source = `const tools = ${JSON.stringify(TOOLS)}; require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); if (m.id === undefined) return; const result = m.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'shop', version: '1' } } : { tools }; process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n'); });`;
    const { serverId } = w.run({ type: 'toolserver.add', payload: { kind: 'local', label: 'Shop', command: joinCommand([process.execPath, '-e', source, 'postgres://shop:hunter22@localhost/shop']) } });
    w.run({ type: 'toolserver.grant', payload: { serverId, projectId: w.projectId, agentId: naml, allowed: true } });
    expect(w.node.core.nodeState().toolServers[0]?.command).toEqual([process.execPath, '•••', '•••', '•••']);
    expect(JSON.stringify(w.node.core.nodeState())).not.toContain('hunter22');
    // The saved server still runs with its real command, and the agent's turn gets that one.
    expect(await w.node.core.query(operator, 'toolserver.test', { serverId })).toMatchObject({ ok: true, data: { ok: true } });
    expect(w.runtime['turnServers'](naml, 'http://127.0.0.1:1/mcp')[0]?.server).toMatchObject({ kind: 'local', args: ['-e', source, 'postgres://shop:hunter22@localhost/shop'] });

    // What a failing server prints goes to every device, so its secrets are taken out.
    const loud = w.run({ type: 'toolserver.add', payload: { kind: 'local', label: 'Loud', command: joinCommand([process.execPath, '-e', 'console.error("cannot connect to " + process.argv[1]); process.exit(1)', 'postgres://shop:hunter22@db/shop']) } });
    const tested = await w.node.core.query(operator, 'toolserver.test', { serverId: loud.serverId });
    expect(JSON.stringify(tested)).not.toContain('hunter22');
    expect(JSON.stringify(tested)).toContain('cannot connect to •••');
    expect(JSON.stringify(w.node.core.nodeState())).not.toContain('hunter22');
  });

  it('starts a local server and lists its tools', async () => {
    const file = localStandIn();
    expect(await probeLocal([process.execPath, file], { cwd: tempDir(), sandbox: null })).toEqual({ ok: true, detail: 'Works · 2 tools: query, list_tables', tools: ['query', 'list_tables'] });
    const failed = await probeLocal([process.execPath, '-e', 'console.error("no database"); process.exit(3)'], { cwd: tempDir(), sandbox: null });
    expect(failed).toMatchObject({ ok: false, tools: [] });
    expect(failed.detail).toMatch(/exit code 3.*no database/);
    expect(await probeLocal(['/no/such/program'], { cwd: tempDir(), sandbox: null })).toMatchObject({ ok: false, detail: expect.stringMatching(/could not start/) as unknown });
  });

  it('reaches a remote server through the node, with its key, only for agents given it', async () => {
    const remote = await remoteStandIn();
    const w = await openWorkshop();
    const naml = w.addAgent('Naml', 'backend', null);
    const fil = w.addAgent('Fil', 'docs', null);
    const operator = { id: 'test-operator', scope: 'operate' } as const;
    const viewer = { id: 'test-viewer', scope: 'view' } as const;

    // A device that only views may not start or call anything.
    expect(await w.node.core.query(viewer, 'toolserver.test', { kind: 'remote', url: remote.url, key: KEY })).toMatchObject({ ok: false });
    expect(await w.node.core.query(operator, 'toolserver.test', { kind: 'remote', url: remote.url, key: KEY })).toMatchObject({ ok: true, data: { ok: true, tools: ['query', 'list_tables'] } });
    expect(w.refuse({ type: 'toolserver.add', payload: { kind: 'remote', label: 'Figma', url: 'http://figma.example.test/mcp', key: KEY } })).toBe('bad_server');
    expect(w.refuse({ type: 'toolserver.add', payload: { kind: 'local', label: 'Figma', command: 'npx figma', key: KEY } })).toBe('bad_server');

    const { serverId } = w.run({ type: 'toolserver.add', payload: { kind: 'remote', label: 'Figma', url: remote.url, key: KEY } });
    const summary = w.node.core.nodeState().toolServers[0];
    expect(summary).toMatchObject({ id: serverId, kind: 'remote', url: remote.url, hasKey: true, check: null });
    expect(JSON.stringify(w.node.core.nodeState())).not.toContain(KEY);
    await w.node.core.query(operator, 'toolserver.test', { serverId });
    expect(w.node.core.nodeState().toolServers[0]?.check).toMatchObject({ ok: true, tools: ['query', 'list_tables'] });
    w.run({ type: 'toolserver.grant', payload: { serverId, projectId: w.projectId, agentId: naml, allowed: true } });

    const token = (agentId: string): string => {
      const value = `token-${agentId}`;
      w.runtime['tokens'].set(value, { agentId, threadId: 'x', turnId: 'x', taskId: null });
      return value;
    };
    const call = (as: string | null) =>
      fetch(`${w.node.core.toolUrl}/servers/${serverId}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(as ? { authorization: `Bearer ${as}` } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} }),
      });
    const before = remote.seen.length;
    const answer = await call(token(naml));
    expect(answer.status).toBe(200);
    expect(answer.headers.get('mcp-session-id')).toBe('session-1');
    expect(await answer.text()).toContain('list_tables');
    // The server got the key, and never the agent's own token.
    expect(remote.seen.at(-1)).toMatchObject({ method: 'POST', auth: `Bearer ${KEY}` });
    expect(remote.seen.some((s) => s.auth?.includes('token-'))).toBe(false);

    expect((await call(token(fil))).status).toBe(401);
    expect((await call(null)).status).toBe(401);
    expect((await call('made-up')).status).toBe(401);
    expect(remote.seen.length).toBe(before + 1);

    // Each agent's turn names the server for its engine.
    expect(w.runtime['turnServers'](naml, w.node.core.toolUrl ?? '')).toEqual([
      { label: 'Figma', server: { name: 'figma', kind: 'remote', url: `${w.node.core.toolUrl}/servers/${serverId}`, tools: ['query', 'list_tables'] } },
    ]);
    expect(w.runtime['turnServers'](fil, w.node.core.toolUrl ?? '')).toEqual([]);

    w.run({ type: 'toolserver.remove', payload: { serverId } });
    expect((await call(token(naml))).status).toBe(401);
    expect(w.node.core.nodeState().toolServers).toEqual([]);
  });

  it('never follows a redirect, so a key goes only where it was given for', async () => {
    const remote = await remoteStandIn({ redirect: true });
    const w = await openWorkshop();
    const naml = w.addAgent('Naml', 'backend', null);
    const tested = await w.node.core.query({ id: 'test-operator', scope: 'operate' }, 'toolserver.test', { kind: 'remote', url: remote.url, key: KEY });
    expect(tested).toMatchObject({ ok: true, data: { ok: false, detail: expect.stringMatching(/redirect/) as unknown } });
    const { serverId } = w.run({ type: 'toolserver.add', payload: { kind: 'remote', label: 'Moved', url: remote.url, key: KEY } });
    w.run({ type: 'toolserver.grant', payload: { serverId, projectId: w.projectId, agentId: naml, allowed: true } });
    w.runtime['tokens'].set('t', { agentId: naml, threadId: 'x', turnId: 'x', taskId: null });
    const answer = await fetch(`${w.node.core.toolUrl}/servers/${serverId}`, { method: 'POST', headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: '{}' });
    expect(answer.status).toBe(502);
  });

  it('gives each engine the servers, and lets OpenCode use their tools only where it may run commands', () => {
    const servers: ExtraServer[] = [
      { name: 'postgres', kind: 'local', command: 'npx', args: ['-y', 'server-postgres'], tools: ['query'] },
      { name: 'figma', kind: 'remote', url: 'http://127.0.0.1:4517/mcp/servers/abc', tools: ['get_file'] },
    ];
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
      servers,
    };
    const codex = codexArgs(options).join(' ');
    expect(codex).toContain('mcp_servers.postgres.command="npx"');
    expect(codex).toContain('mcp_servers.postgres.args=["-y","server-postgres"]');
    expect(codex).toContain('mcp_servers.figma.url="http://127.0.0.1:4517/mcp/servers/abc"');
    expect(codex).not.toContain('secret-token');

    const config = openCodeConfig(options, '/i.md');
    expect(config.mcp).toMatchObject({ postgres: { type: 'local', command: ['npx', '-y', 'server-postgres'] }, figma: { type: 'remote' }, warsha: { type: 'remote' } });
    expect(openCodePermissions('auto', servers)).toMatchObject({ postgres_query: 'allow', figma_get_file: 'allow' });
    for (const mode of ['supervised', 'accept-edits'] as const) {
      expect(openCodePermissions(mode, servers)).not.toHaveProperty('postgres_query');
      expect(openCodePermissions(mode, servers)['*']).toBe('deny');
    }
  });

  it('lets an agent read its skills without asking, and nothing else outside its folder', () => {
    const options = { cwd: '/w', prompt: 'p', systemPrompt: 's', resumeRef: null, model: null, permissionMode: 'supervised' as const, home: '/h', context: { agentName: 'Naml', role: 'backend', taskKey: null, stageKey: null }, tools: null, sandbox: null, skillsDir: '/h/skills' };
    const args = claudeArgs(options, '/h/mcp.json');
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('Read(//h/skills/**)');
    expect(claudeArgs({ ...options, skillsDir: null }, '/h/mcp.json')).not.toContain('--allowedTools');
    expect(openCodePermissions('supervised', [], '/h/skills').external_directory).toEqual({ '*': 'deny', '/h/skills/**': 'allow' });
    expect(openCodePermissions('supervised').external_directory).toBe('deny');
  });
});
