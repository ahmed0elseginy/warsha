import type { IncomingMessage, ServerResponse } from 'node:http';
import type { NodeCore } from './core.js';
import { errorMessage } from './health.js';

export const TOOL_PATH = '/mcp';
const MAX_BODY = 1024 * 1024;
const PROTOCOL = '2025-06-18';

interface Rpc {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: { name?: unknown; arguments?: unknown; protocolVersion?: unknown };
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('too large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

/**
 * The tool server agents call (plan 3.3), speaking MCP over HTTP. Every request carries the
 * token of one agent's running turn; the node knows from it who is asking and checks what
 * that agent may do. A token stops working when its turn ends.
 */
export async function handleToolRequest(core: NodeCore, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const send = (status: number, body?: unknown): void => {
    if (body === undefined) {
      response.writeHead(status).end();
      return;
    }
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  };
  if (request.method !== 'POST') return send(405, { error: 'Only POST is supported.' });
  const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
  const caller = token ? core.resolveAgentToken(token) : null;
  if (!caller) return send(401, { error: 'Unknown or expired agent token.' });

  let message: Rpc;
  try {
    message = JSON.parse(await readBody(request)) as Rpc;
  } catch {
    return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  }
  const { id, method } = message;
  // A message without an id is a notification and gets no answer.
  if (id === undefined || id === null) return send(202);
  const result = (value: unknown): void => send(200, { jsonrpc: '2.0', id, result: value });

  try {
    switch (method) {
      case 'initialize':
        return result({
          protocolVersion: typeof message.params?.protocolVersion === 'string' ? message.params.protocolVersion : PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: { name: 'warsha', version: '0.0.0' },
        });
      case 'ping':
        return result({});
      case 'tools/list':
        return result({
          tools: caller.runtime.toolsFor(caller.context).map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
        });
      case 'tools/call': {
        const name = typeof message.params?.name === 'string' ? message.params.name : '';
        const outcome = await caller.runtime.callTool(caller.context, name, message.params?.arguments ?? {});
        const content: unknown[] = [{ type: 'text', text: outcome.text }];
        if (outcome.image) content.push({ type: 'image', data: outcome.image.data, mimeType: outcome.image.mimeType });
        return result({ content, isError: !outcome.ok });
      }
      default:
        return send(200, { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method "${String(method)}"` } });
    }
  } catch (error) {
    core.health.report('tools', { state: 'degraded', reason: `A tool call failed: ${errorMessage(error)}` });
    return send(200, { jsonrpc: '2.0', id, error: { code: -32603, message: 'The workshop could not run that tool.' } });
  }
}
