#!/usr/bin/env node
import { basename, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { CommandRejectedError, NodeClient, nodeUrl } from '@warsha/client-runtime';
import { ClientScope, HealthState, NodeState, ProjectState, projectTopic, type Topic } from '@warsha/contracts';
import { Config } from './config.js';
import { errorMessage } from './health.js';
import { readLocalIdentity } from './localClient.js';
import { backupProject, restoreProject } from './backup.js';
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
  agents <project>            List a project's agents and what each is doing
  tasks <project>             List a project's tasks and their stages
  task new <project> <title> [--description <text>] [--start]
                              Add a task; --start sends it to the first stage at once
  send <project> <agent> <message>
                              Send a message to an agent, as from you
  backup <project> [<file>]   Write the project's log to one file (works while the node runs)
  restore <file> --path <folder> [--name <name>]
                              Put a backed-up project on this node. Stop the node first

  A project or an agent may be named by its id or its name.

Options:
  --json                      Print JSON instead of text, for scripts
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
function snapshotOf(client: NodeClient, topic: Topic): Promise<unknown> {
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

/** Finds one project by id or by name. */
function findProject(state: NodeState, wanted: string | undefined): NodeState['projects'][number] {
  if (!wanted) fail('Name the project. "warsha projects" lists them.');
  const live = state.projects.filter((p) => p.status !== 'archived');
  const found = live.find((p) => p.id === wanted) ?? live.filter((p) => p.name === wanted);
  if (Array.isArray(found)) {
    if (found.length === 1 && found[0]) return found[0];
    fail(found.length === 0 ? `There is no project "${wanted}".` : `More than one project is called "${wanted}". Use its id.`);
  }
  return found;
}

/** Finds one agent of a project by id or by name, ignoring removed agents. */
function findAgent(state: ProjectState, wanted: string | undefined): ProjectState['agents'][number] {
  if (!wanted) fail('Name the agent. "warsha agents <project>" lists them.');
  const live = state.agents.filter((a) => !a.removed);
  const found = live.find((a) => a.id === wanted) ?? live.find((a) => a.name.toLowerCase() === wanted.toLowerCase());
  if (!found) fail(`There is no agent "${wanted}" in this project.`);
  return found;
}

async function projectState(client: NodeClient, projectId: string): Promise<ProjectState> {
  return ProjectState.parse(await snapshotOf(client, projectTopic(projectId)));
}

async function backup(dataDir: string, client: NodeClient | null, wanted: string | undefined, file: string | undefined, json: boolean): Promise<void> {
  let projectId = wanted;
  let name = wanted ?? '';
  if (client) {
    const project = findProject(NodeState.parse(await snapshotOf(client, 'node')), wanted);
    projectId = project.id;
    name = project.name;
  }
  if (!projectId) fail('Name the project. "warsha projects" lists them.');
  const day = new Date().toISOString().slice(0, 10);
  const target = resolve(file ?? `${name.replace(/[^A-Za-z0-9_-]+/g, '-') || 'project'}-${day}.warsha`);
  const info = await backupProject(dataDir, projectId, target);
  if (json) print(JSON.stringify({ file: target, ...info }));
  else print(`Backed up "${info.name}" to ${target}`);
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
  // A promise nobody waited for is written down; it does not end the node and every agent's work with it.
  process.on('unhandledRejection', (reason) => console.error(`Unhandled: ${errorMessage(reason)}`));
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
      json: { type: 'boolean' },
      path: { type: 'string' },
      description: { type: 'string' },
      start: { type: 'boolean' },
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

  const json = values.json === true;

  if (command === 'restore') {
    const [file] = rest;
    if (!file || !values.path) fail('Usage: warsha restore <file> --path <folder> [--name <name>]');
    try {
      const info = restoreProject(dataDir, resolve(file), { path: resolve(values.path), name: values.name });
      if (json) print(JSON.stringify(info));
      else print(`Restored "${info.name}" (${info.projectId}) at ${info.path}. Start the node to use it.`);
    } catch (error) {
      fail(errorMessage(error));
    }
    return;
  }

  const known = ['open', 'status', 'pair', 'clients', 'revoke', 'projects', 'project', 'agents', 'tasks', 'task', 'send', 'backup'];
  if (!known.includes(command)) fail(`Unknown command "${command}".\n\n${USAGE}`);

  if (command === 'backup') {
    // Named by id, a backup needs no running node. By name, the node is asked which project that is.
    const [wanted, file] = rest;
    const byId = wanted !== undefined && /^[0-9a-f-]{36}$/.test(wanted);
    let client: NodeClient | null = null;
    try {
      if (!byId) client = await connect(dataDir, port);
      await backup(dataDir, client, wanted, file, json);
    } catch (error) {
      client?.close();
      fail(errorMessage(error));
    }
    client?.close();
    return;
  }

  const client = await connect(dataDir, port);
  try {
    switch (command) {
      case 'status': {
        const health = HealthState.parse(await snapshotOf(client, 'health'));
        if (json) {
          print(JSON.stringify({ nodeId: client.nodeId, ...health }));
          break;
        }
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
        if (json) {
          print(JSON.stringify(state.clients));
          break;
        }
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
        if (json) {
          print(JSON.stringify(state.projects));
          break;
        }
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
        if (json) print(JSON.stringify(result));
        else print(`Project added: ${result.projectId}`);
        break;
      }
      case 'agents': {
        const project = findProject(NodeState.parse(await snapshotOf(client, 'node')), rest[0]);
        const agents = (await projectState(client, project.id)).agents.filter((a) => !a.removed);
        if (json) {
          print(JSON.stringify(agents));
          break;
        }
        if (agents.length === 0) print('No agents yet.');
        for (const a of agents) {
          const why = a.statusReason ? `: ${a.statusReason}` : '';
          print(`${a.id}  ${a.name.padEnd(12)}  ${a.engine.padEnd(12)}  ${a.status}${why}`);
        }
        break;
      }
      case 'tasks': {
        const project = findProject(NodeState.parse(await snapshotOf(client, 'node')), rest[0]);
        const state = await projectState(client, project.id);
        if (json) {
          print(JSON.stringify(state.tasks));
          break;
        }
        if (state.tasks.length === 0) print('No tasks yet.');
        for (const t of state.tasks) {
          const who = state.agents.find((a) => a.id === t.assigneeId)?.name;
          print(`${t.key.padEnd(6)}  ${t.stage.padEnd(10)}  ${t.title}${who ? `  (${who})` : ''}${t.hold ? '  [held]' : ''}`);
        }
        break;
      }
      case 'task': {
        const [action, wanted, ...words] = rest;
        const title = words.join(' ').trim();
        if (action !== 'new' || !title) fail('Usage: warsha task new <project> <title> [--description <text>] [--start]');
        const project = findProject(NodeState.parse(await snapshotOf(client, 'node')), wanted);
        const result = await client.command({
          type: 'task.create',
          payload: { projectId: project.id, title, description: values.description ?? '', start: values.start === true },
        });
        if (json) print(JSON.stringify(result));
        else print(`Task ${result.key} added${values.start ? ' and started' : ' to the backlog'}.`);
        break;
      }
      case 'send': {
        const [wanted, agentName, ...words] = rest;
        const body = words.join(' ').trim();
        if (!body) fail('Usage: warsha send <project> <agent> <message>');
        const project = findProject(NodeState.parse(await snapshotOf(client, 'node')), wanted);
        const agent = findAgent(await projectState(client, project.id), agentName);
        const result = await client.command({ type: 'message.send', payload: { projectId: project.id, agentId: agent.id, body } });
        if (json) print(JSON.stringify(result));
        else print(`Sent to ${agent.name}.`);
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
