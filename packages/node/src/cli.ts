#!/usr/bin/env node
import { basename, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { CommandRejectedError, NodeClient, nodeUrl } from '@warsha/client-runtime';
import { ClientScope, HealthState, NodeState } from '@warsha/contracts';
import { Config } from './config.js';
import { errorMessage } from './health.js';
import { readLocalIdentity } from './localClient.js';
import { startNode } from './node.js';
import { defaultDataDir, files } from './paths.js';
import { readFileSync } from 'node:fs';

const USAGE = `Warsha node

Usage: warsha <command> [options]

  serve                       Start the node and keep it running
  open                        Print a link that opens the app in a browser, already paired
  status                      Show the health of the running node
  pair [--scope <scope>]      Show a one-time code for pairing a device
                              scope: view (default), answer or operate
  clients                     List paired devices
  revoke <client-id>          Remove a device's access
  projects                    List projects
  project add <folder> [--name <name>]
                              Register a folder as a project

Options:
  --report                    With serve: print one JSON line when ready or failed, for the desktop app
  --data-dir <folder>         Where the node keeps its data (default: ${defaultDataDir()})
  --port <number>             Port to listen on or connect to (default: from settings)
`;

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function print(line = ''): void {
  process.stdout.write(`${line}\n`);
}

function parsePort(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) fail(`"${value}" is not a port number.`);
  return port;
}

/** Connects to the node running on this machine, as this machine's own client. */
async function connect(dataDir: string, portOption: number | undefined): Promise<NodeClient> {
  const identity = readLocalIdentity(dataDir);
  if (!identity) fail(`No node has been started with the data folder ${dataDir}. Run "warsha serve" first.`);
  let port = portOption;
  if (port === undefined) {
    port = Config.parse(JSON.parse(readFileSync(files.config(dataDir), 'utf8'))).port;
  }
  const client = new NodeClient({ url: nodeUrl('127.0.0.1', port), identity });
  client.connect();
  const ready = client.whenReady();
  const offline = new Promise<never>((_resolve, reject) => {
    const stop = client.onStatus((status) => {
      if (status !== 'offline') return;
      stop();
      reject(new Error(`No node is answering on port ${port}. Is "warsha serve" running?`));
    });
  });
  try {
    await Promise.race([ready, offline]);
  } catch (error) {
    client.close();
    throw error;
  }
  return client;
}

/** Subscribes, waits for the first snapshot, and returns it. */
function snapshotOf(client: NodeClient, topic: 'node' | 'health'): Promise<unknown> {
  return new Promise((resolvePromise) => {
    const stop = client.subscribe(topic, {
      onSnapshot: (state) => {
        stop();
        resolvePromise(state);
      },
      onEvent: () => undefined,
    });
  });
}

async function serve(dataDir: string, port: number | undefined, report: boolean): Promise<void> {
  let node: Awaited<ReturnType<typeof startNode>>;
  try {
    node = await startNode({ dataDir, port, log: (message) => process.stderr.write(`${message}\n`) });
  } catch (error) {
    // The desktop app reads this line to say why the node did not start.
    if (report) print(JSON.stringify({ failed: { message: errorMessage(error), code: (error as { code?: unknown }).code ?? null } }));
    throw error;
  }
  if (report) print(JSON.stringify({ ready: { port: node.port, nodeId: node.core.nodeId } }));
  print(`Warsha node ${node.core.nodeId}`);
  print(`Listening on ${nodeUrl('127.0.0.1', node.port)} (this machine only)`);
  print('Run "warsha open" in another terminal for a link to the app.');
  print(`Data folder: ${dataDir}`);
  for (const service of node.core.health.snapshot().services) {
    if (service.state !== 'ok') print(`Warning, ${service.service}: ${service.reason ?? service.state}`);
  }
  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    node.stop().then(
      () => process.exit(0),
      (error: unknown) => fail(`The node did not stop cleanly: ${errorMessage(error)}`),
    );
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  // Started by the desktop app: it asks over this channel, which works the same on every
  // system, and a node whose app has gone away stops instead of running on unseen.
  if (process.send) {
    process.on('message', (message) => {
      if (message === 'stop') stop();
    });
    process.on('disconnect', stop);
  }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'data-dir': { type: 'string' },
      port: { type: 'string' },
      scope: { type: 'string' },
      name: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      report: { type: 'boolean' },
    },
  });
  const [command, ...rest] = positionals;
  if (values.help || command === undefined) {
    print(USAGE);
    return;
  }
  const dataDir = resolve(values['data-dir'] ?? defaultDataDir());
  const port = parsePort(values.port);

  if (command === 'serve') {
    await serve(dataDir, port, values.report === true);
    return;
  }

  const known = ['open', 'status', 'pair', 'clients', 'revoke', 'projects', 'project'];
  if (!known.includes(command)) fail(`Unknown command "${command}".\n\n${USAGE}`);

  const client = await connect(dataDir, port);
  try {
    switch (command) {
      case 'status': {
        const health = HealthState.parse(await snapshotOf(client, 'health'));
        print(`Node ${client.nodeId ?? ''}`);
        for (const service of health.services) {
          print(`  ${service.service.padEnd(12)} ${service.state}${service.reason ? `: ${service.reason}` : ''}`);
        }
        break;
      }
      case 'open': {
        const result = await client.command({ type: 'pairing.createCode', payload: { scope: 'operate' } });
        const address = port ?? Config.parse(JSON.parse(readFileSync(files.config(dataDir), 'utf8'))).port;
        print('Open this link in a browser on this computer:');
        print();
        print(`  http://127.0.0.1:${address}/#pair=${result.code}`);
        print();
        print(`It pairs that browser with full control, works once, and is valid until ${new Date(result.expiresAt).toLocaleTimeString()}.`);
        print(`A browser that is already paired only needs http://127.0.0.1:${address}/`);
        break;
      }
      case 'pair': {
        const scope = ClientScope.safeParse(values.scope ?? 'view');
        if (!scope.success) fail('The scope must be view, answer or operate.');
        const result = await client.command({ type: 'pairing.createCode', payload: { scope: scope.data } });
        print(`Pairing code: ${result.code}`);
        print(`Permission:   ${result.scope}`);
        print(`Valid until:  ${new Date(result.expiresAt).toLocaleTimeString()} (one use)`);
        break;
      }
      case 'clients': {
        const state = NodeState.parse(await snapshotOf(client, 'node'));
        for (const c of state.clients) {
          const note = c.revoked ? ' (revoked)' : '';
          print(`${c.id}  ${c.scope.padEnd(7)}  ${c.name}${note}`);
        }
        break;
      }
      case 'revoke': {
        const [clientId] = rest;
        if (!clientId) fail('Give the id of the device to revoke. "warsha clients" lists them.');
        await client.command({ type: 'client.revoke', payload: { clientId } });
        print('Access revoked.');
        break;
      }
      case 'projects': {
        const state = NodeState.parse(await snapshotOf(client, 'node'));
        if (state.projects.length === 0) print('No projects yet.');
        for (const p of state.projects) print(`${p.id}  ${p.status.padEnd(12)}  ${p.name}  ${p.path}`);
        break;
      }
      case 'project': {
        const [action, folder] = rest;
        if (action !== 'add' || !folder) fail('Usage: warsha project add <folder> [--name <name>]');
        const path = resolve(folder);
        const result = await client.command({
          type: 'project.create',
          payload: { name: values.name ?? basename(path), path },
        });
        print(`Project added: ${result.projectId}`);
        break;
      }
    }
  } catch (error) {
    client.close();
    fail(error instanceof CommandRejectedError ? error.message : errorMessage(error));
  }
  client.close();
}

main().catch((error: unknown) => fail(errorMessage(error)));
