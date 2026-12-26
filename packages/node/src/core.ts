import { handleHook, secretRef } from './webhooks.js';
import { normalizeBaseUrl, resolvePath, sendRequest, testKey } from './services.js';
import { maskCommand, probeLocal, probeRemote, splitCommand, withoutSecrets, type ProbeResult } from './toolServers.js';
import { SealedStore } from './sealed.js';
import { openTerminal } from './engines/terminal.js';
import { Scheduler } from './scheduler.js';
import { hostname } from 'node:os';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, type JsonWebKey } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import {
  commandDefs,
  DEFAULT_STAGES,
  PRIVATE_NODE_EVENTS,
  queryDefs,
  scopeAllows,
  type Actor,
  type AnyEvent,
  type ClientScope,
  type Command,
  type CommandPayload,
  type CommandResult,
  type CommandType,
  type ErrorCode,
  type NodeEvent,
  type NodeEventType,
  type NodeState,
  type ProjectEventType,
  type QueryType,
  type Receipt,
  type Topic,
  type AgentRole,
  liveTopic,
} from '@warsha/contracts';
import { z } from 'zod';
import {
  CLIENT_IDLE_LIMIT_MS,
  hashPairingCode,
  newPairingCode,
  newSecret,
  PAIRING_CODE_TTL_MS,
  verifyAuth,
} from './auth.js';
import { listeningPorts, PortForwards } from './network/ports.js';
import { RelayLink, relayUrlProblem } from './network/relay.js';
import { RelayPreviews } from './network/relayPreviews.js';
import { AgentBrowsers, OwnerInput } from './browser/agentBrowser.js';
import type { FoundBrowser } from './browser/findBrowser.js';
import { hostDecider } from './browser/guard.js';
import { isNoticeEndpoint, newVapidKeys, noticeFor, sendWebPush, type SendPush, type VapidKeys } from './network/push.js';
import { Previews } from './previews.js';
import { EngineRegistry } from './engines/registry.js';
import { HealthRegistry } from './health.js';
import { OutboxRunner } from './outbox.js';
import { files } from './paths.js';
import { projectHandlers, type ProjectCommandType, type ProjectCtx } from './projectCommands.js';
import { ProjectRuntime, Rejected, type ServiceBroker, type ToolContext } from './runtime.js';
import type { EventStore, Tx } from './store/eventStore.js';
import {
  findActiveProjectByPath,
  findUsableCode,
  getClient,
  getPerson,
  listPeople,
  personClients,
  type Person,
  getProject,
  hasOpenCodes,
  listClients,
  listLiveLocalClients,
  listProjects,
  hasPushSubscription,
  networkSetting,
  relaySetting,
  notificationSetting,
  openNodeStore,
  pushTargets,
  type NodeStore,
  getService,
  grantedServices,
  listServices,
  getToolServer,
  grantedToolServers,
  listToolServers,
  getSkill,
  grantedSkills,
  listSkillGrants,
  listSkills,
} from './store/nodeStore.js';
import { openProjectStore, searchNotes } from './store/projectStore.js';
import { exportFileName, memoryMarkdown } from './memory.js';

export interface CoreOptions {
  dataDir: string;
  now?: () => Date;
  health?: HealthRegistry;
  engines?: EngineRegistry;
  log?: (message: string) => void;
  minuteMs?: number;
  /** How notices reach a push service. Tests pass their own. */
  sendPush?: SendPush;
  /** Which installed browser agents use. Tests pass their own, or none. */
  findBrowser?: () => FoundBrowser | null;
}

/** What the network side reports for the `node.network` query. Set by the node at start. */
export interface NetworkStatus {
  running: boolean;
  port: number | null;
  addresses: string[];
  caName: string | null;
  caFingerprint: string | null;
  problem: string | null;
}

/** A client the node has authenticated on this connection. */
export interface AuthedClient {
  id: string;
  scope: ClientScope;
  /** The teammate this device belongs to. Absent or null: the owner. */
  personId?: string | null;
}

/** Where a subscription delivers. The API server implements it per connection. */
export interface Sink {
  snapshot(topic: Topic, seq: number, state: unknown): void;
  event(topic: Topic, event: AnyEvent): void;
}

export type Result<T> = ({ ok: true } & T) | { ok: false; code: ErrorCode; message: string };

/** Thrown by a command handler to say no. Becomes a stored `rejected` receipt. */
export { Rejected as CommandRejected };
const CommandRejected = Rejected;

type NodeCommandType = Exclude<CommandType, ProjectCommandType>;

interface Ctx {
  tx: Tx<NodeEventType>;
  actor: Actor;
  commandId: string;
  /** The teammate sending it; null for the owner. */
  personId: string | null;
}

/** One handler per command. A command without one is a type error. */
type NodeHandlers = { [K in NodeCommandType]: (ctx: Ctx, payload: CommandPayload<K>) => CommandResult<K> };

const InitProjectEffect = z.object({ projectId: z.string() });

/** How far behind a client may be and still be caught up with events instead of a snapshot. */
const MAX_CATCH_UP = 1000;

const NODE_ACTOR_ID = 'node';
/** Enough for any one person; a cap keeps a runaway client from filling the store. */
const MAX_SERVICES = 50;
const MAX_SKILLS = 100;
const MAX_TOOL_SERVERS = 30;
const MAX_PEOPLE = 50;
/** How long an invite stays usable: long enough to reach someone, short enough to forget. */
const INVITE_TTL_MS = 2 * 24 * 60 * 60_000;
/**
 * The node-wide commands a teammate may send: adding a device of their own, ending one of
 * their own devices, and push notices. Everything else at node level is the owner's.
 */
const TEAM_NODE_COMMANDS = new Set<string>(['pairing.createCode', 'client.revoke', 'push.subscribe', 'push.unsubscribe']);
/**
 * Project commands that stay the owner's even in a shared project. Guard rails hold the token
 * caps and the sandbox, which spend and protect the owner's computer. Triggers start work by
 * themselves, and a webhook's secret would let someone start it after they were removed.
 * Deciding on a webhook call that is waiting stays a Member's. Every other trigger command,
 * including any added later, is the owner's.
 */
const ownerProjectCommand = (type: string): boolean => type === 'limits.set' || (type.startsWith('trigger.') && type !== 'trigger.delivery');
/** Project queries that stay the owner's: a webhook's secret. */
const OWNER_PROJECT_QUERIES = new Set<string>(['trigger.secret']);
/**
 * Node-wide queries a teammate may make. `relay.status` gives the link for adding a device of
 * theirs; `browser.list` is narrowed to their projects.
 */
const TEAM_NODE_QUERIES = new Set<string>(['push.config', 'browser.list', 'relay.status']);
const serviceRef = (serviceId: string): string => `service:${serviceId}`;
const toolServerRef = (serverId: string): string => `toolserver:${serverId}`;
/** A local server's real command, sealed: the log and devices get a copy with its secrets masked. */
const toolCommandRef = (serverId: string): string => `toolserver-command:${serverId}`;
/** A key or token an engine signs in with. Sealed for that engine as its use. */
const engineSignInRef = (engineId: string): string => `engine-signin:${engineId}`;
/** After a sign-in window opens, how long and how often the node looks for the new sign-in. */
const SIGN_IN_WATCH_MS = 10 * 60_000;
const SIGN_IN_STEP_MS = 3000;

/**
 * The headless core (plan 3.1). It owns the databases and decides everything; the API
 * server and the command line are only ways to reach it.
 */
export class NodeCore {
  readonly health: HealthRegistry;
  readonly nodeId: string;
  /** Private: signs the node's side of each relay tunnel. */
  readonly identityKey: JsonWebKey;
  /** The identity key's public half, raw Ed25519 in base64url. */
  readonly nodeKey: string;
  readonly ownerId: string;
  readonly dataDir: string;

  private readonly now: () => Date;
  private readonly nodeStore: NodeStore;
  private readonly outbox: OutboxRunner<NodeEventType>;
  readonly engines: EngineRegistry;
  /** Set by the API server once it listens: where agents reach the tool server. */
  toolUrl: string | null = null;
  private readonly runtimes = new Map<string, ProjectRuntime>();
  /** Links that show a task's folder in a browser for a while. */
  readonly previews = new Previews();
  private readonly log: (message: string) => void;
  private readonly minuteMs: number;
  private readonly sinks = new Map<Topic, Set<Sink>>();
  private readonly revokedListeners = new Set<(clientId: string) => void>();
  private readonly accessListeners = new Set<(clientId: string) => void>();
  /** Teammates following the `node` topic: each gets its own view, sent whole. */
  private readonly teamNodeSinks = new Map<Sink, AuthedClient>();
  private readonly networkListeners = new Set<(lan: boolean) => void>();
  /** Dev servers on this computer, forwarded to phones on the network. */
  readonly ports = new PortForwards();
  /** Dev servers forwarded through the relay, and share links to them. */
  /** The browsers agents drive, which a person can watch and use too. */
  readonly browsers: AgentBrowsers;
  readonly relayPreviews = new RelayPreviews(async (port) => {
    const found = (await listeningPorts([...this.ownPorts(), ...this.ports.ownPorts()], this.portRoots())).find((p) => p.port === port);
    return found !== undefined && !found.blocked;
  });
  /** The link out to a relay, when the owner set one. Started by the node once its port is open. */
  readonly relay: RelayLink;
  /** The node's loopback API port, where relayed clients are handed. Set by the node. */
  apiPort: () => number = () => 0;
  /** Ports the node itself listens on, never offered as previews. Set by the node. */
  ownPorts: () => number[] = () => [];
  /** Set by the node once the network side exists. */
  networkStatus: () => NetworkStatus = () => ({ running: false, port: null, addresses: [], caName: null, caFingerprint: null, problem: null });
  private readonly vapid: VapidKeys;
  private readonly sendPush: SendPush;
  private readonly pairingSecret: string;
  private readonly handlers: NodeHandlers;
  /** All timed work: schedules now, more later (plan 3.7). */
  readonly scheduler: Scheduler;
  /** Keys and tokens, sealed apart from the event log (plan 3.6). Values never reach clients. */
  readonly sealed: SealedStore;
  private closed = false;
  /** Push notices on their way, so tests can wait for them. */
  private readonly pending = new Set<Promise<void>>();

  constructor(options: CoreOptions) {
    this.dataDir = options.dataDir;
    this.browsers = new AgentBrowsers(
      files.browsersDir(this.dataDir),
      hostDecider(async () => new Set((await listeningPorts([...this.ownPorts(), ...this.ports.ownPorts()], this.portRoots())).filter((p) => !p.blocked).map((p) => p.port))),
      options.findBrowser,
    );
    this.now = options.now ?? (() => new Date());
    this.health = options.health ?? new HealthRegistry(this.now);
    this.engines = options.engines ?? new EngineRegistry();
    this.log = options.log ?? (() => undefined);
    this.minuteMs = options.minuteMs ?? 60_000;
    mkdirSync(files.projectsDir(this.dataDir), { recursive: true, mode: 0o700 });

    this.nodeStore = openNodeStore(files.nodeDb(this.dataDir), { now: this.now });
    this.ownerId = this.nodeStore.ownerId;
    this.nodeId = this.metaOrCreate('node_id', randomUUID);
    this.pairingSecret = this.metaOrCreate('pairing_secret', newSecret);
    // The node's identity key. Devices that pair learn its public half and check it when
    // they come through a relay, so a relay cannot pose as this node.
    this.identityKey = JSON.parse(
      this.metaOrCreate('identity_key', () => JSON.stringify(generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' }))),
    ) as JsonWebKey;
    this.nodeKey = this.identityKey.x!;
    this.relay = new RelayLink({
      identityKey: this.identityKey,
      nodeKey: this.nodeKey,
      apiPort: () => this.apiPort(),
      log: this.log,
      onHttp: (request, reply) => this.relayPreviews.handle(request, reply),
      onHook: (request, reply) => {
        void handleHook(
          {
            runtimes: () => listProjects(this.nodeStore.db).filter((p) => p.status === 'ready').map((p) => this.runtime(p.id)),
            secret: (triggerId, hookId) => this.sealed.open(secretRef(triggerId), hookId),
            route: () => this.relay.route(),
            now: () => this.now().getTime(),
          },
          request,
          reply,
        ).catch((error: unknown) => {
          this.log(`A webhook call failed: ${error instanceof Error ? error.message : String(error)}`);
          try {
            reply.head(500, { 'content-type': 'text/plain; charset=utf-8' });
            reply.body.end('Something went wrong.\n');
          } catch {
            // The stream is gone.
          }
        });
      },
    });
    this.vapid = JSON.parse(this.metaOrCreate('vapid_keys', () => JSON.stringify(newVapidKeys()))) as VapidKeys;
    this.sendPush = options.sendPush ?? sendWebPush;
    this.health.report('node-store', { state: 'ok' });
    this.sealed = new SealedStore(files.sealedDb(this.dataDir), files.storeKey(this.dataDir), this.now);
    const sealedState = this.sealed.state;
    this.health.report('sealed-store', sealedState.state === 'ok' ? { state: 'ok' } : { state: 'degraded', reason: sealedState.reason });

    this.handlers = this.createHandlers();
    this.nodeStore.onCommit((events) => this.publishNodeEvents(events));
    this.health.onChange((state) => {
      for (const sink of this.sinks.get('health') ?? []) sink.snapshot('health', 0, state);
    });

    this.outbox = new OutboxRunner(this.nodeStore, this.health, 'outbox');
    this.outbox.register('project.init', (payload) => this.initProject(InitProjectEffect.parse(payload).projectId));
    // Effects queued before a crash or a stop are picked up here.
    this.outbox.kick();

    this.engines.onChange((state) => {
      for (const sink of this.sinks.get('engines') ?? []) sink.snapshot('engines', 0, state);
    });
    this.engines.savedSignIn = (engineId) => {
      const ref = engineSignInRef(engineId);
      return this.sealed.state.state === 'ok' && this.sealed.has(ref) ? this.sealed.open(ref, engineId) : null;
    };
    // Work goes on with no client connected, so every project is opened at start.
    for (const project of listProjects(this.nodeStore.db)) {
      if (project.status === 'ready') this.runtime(project.id);
    }

    this.scheduler = new Scheduler(this.health, this.now, this.log);
    this.scheduler.add('triggers', (now) => {
      for (const runtime of this.runtimes.values()) runtime.tick(now);
    });
    this.scheduler.start();
  }

  private metaOrCreate(key: string, create: () => string): string {
    const stored = this.nodeStore.getMeta(key);
    if (stored !== null) return stored;
    const value = create();
    this.nodeStore.setMeta(key, value);
    return value;
  }

  // ---- Pairing and authentication -------------------------------------------------

  /** Trades a one-time code for a client record holding the given public key. */
  pair(code: string, publicKey: string, deviceName: string): Result<{ client: AuthedClient }> {
    const codeHash = hashPairingCode(this.pairingSecret, code);
    return this.nodeStore.transact((tx) => {
      const usable = findUsableCode(tx.db, codeHash, tx.now);
      if (!usable) {
        // Count the miss against every open code, so guessing voids them after a few tries.
        if (hasOpenCodes(tx.db, tx.now)) {
          tx.append('pairing.failed', {}, { actor: { kind: 'node', id: NODE_ACTOR_ID } });
        }
        return { ok: false, code: 'pairing_failed', message: 'That pairing code is wrong, used or expired.' };
      }
      // An invite, or a teammate's own code, joins the device as that person, with their role.
      const person = usable.person_id === null ? null : getPerson(tx.db, usable.person_id);
      if (usable.person_id !== null && !person) {
        return { ok: false, code: 'pairing_failed', message: 'That pairing code is wrong, used or expired.' };
      }
      const clientId = randomUUID();
      const scope = person ? person.role : usable.scope;
      tx.append(
        'client.paired',
        { clientId, name: deviceName, publicKey, scope, kind: 'device', codeId: usable.id, personId: person?.id ?? null },
        { actor: { kind: 'client', id: clientId } },
      );
      return { ok: true, client: { id: clientId, scope, personId: person?.id ?? null } };
    });
  }

  /** Checks the signature a client made over its connection's nonce. */
  authenticate(clientId: string, nonce: string, signature: string): Result<{ client: AuthedClient }> {
    const row = getClient(this.nodeStore.db, clientId);
    if (!row) return { ok: false, code: 'unknown_client', message: 'This device is not paired with this node.' };
    if (row.revoked_at !== null) {
      return { ok: false, code: 'revoked', message: 'Access for this device was revoked.' };
    }
    const lastUsed = Date.parse(row.last_seen_at ?? row.paired_at);
    if (row.kind === 'device' && this.now().getTime() - lastUsed > CLIENT_IDLE_LIMIT_MS) {
      return {
        ok: false,
        code: 'pairing_expired',
        message: 'This device has not connected for 30 days and must be paired again.',
      };
    }
    if (!verifyAuth(row.public_key, nonce, signature)) {
      return { ok: false, code: 'bad_signature', message: 'This device could not prove its identity.' };
    }
    const client = this.currentClient(clientId);
    if (!client) return { ok: false, code: 'revoked', message: 'Access for this device was revoked.' };
    this.nodeStore.transact((tx) => {
      tx.append('client.connected', { clientId }, { actor: { kind: 'client', id: clientId } });
    });
    return { ok: true, client };
  }

  /**
   * The client as it stands now, or null once it is revoked. Checked before every command. A
   * teammate's device has their role as it is now, and ends with them.
   */
  currentClient(clientId: string): AuthedClient | null {
    const row = getClient(this.nodeStore.db, clientId);
    if (!row || row.revoked_at !== null) return null;
    if (row.person_id === null) return { id: row.id, scope: row.scope, personId: null };
    const person = getPerson(this.nodeStore.db, row.person_id);
    return person ? { id: row.id, scope: person.role, personId: person.id } : null;
  }

  /** The teammate behind a client: null for the owner, `false` when they were removed. */
  private personOf(client: AuthedClient): Person | null | false {
    if (!client.personId) return null;
    return getPerson(this.nodeStore.db, client.personId) ?? false;
  }

  /** Called with each device of a teammate whose role or projects changed, to reconnect it. */
  onAccessChanged(listener: (clientId: string) => void): () => void {
    this.accessListeners.add(listener);
    return () => this.accessListeners.delete(listener);
  }

  /**
   * What an invite offers, for the page that asks before joining. A wrong code counts against
   * every open code, as a wrong pairing does. A plain pairing code says nothing of anyone.
   */
  peekInvite(code: string): Result<{ invite: { person: string; role: ClientScope; projects: string[]; node: string } | null }> {
    const codeHash = hashPairingCode(this.pairingSecret, code);
    return this.nodeStore.transact((tx) => {
      const usable = findUsableCode(tx.db, codeHash, tx.now);
      const person = usable?.person_id ? getPerson(tx.db, usable.person_id) : null;
      if (!usable || (usable.person_id !== null && !person)) {
        if (hasOpenCodes(tx.db, tx.now)) tx.append('pairing.failed', {}, { actor: { kind: 'node', id: NODE_ACTOR_ID } });
        return { ok: false, code: 'pairing_failed', message: 'That invite is wrong, used or ended. Ask for a new one.' };
      }
      if (!person) return { ok: true, invite: null };
      const names = listProjects(tx.db).filter((p) => person.projects.includes(p.id) && p.status !== 'archived').map((p) => p.name);
      return { ok: true, invite: { person: person.name, role: person.role, projects: names, node: hostname() } };
    });
  }

  /**
   * Makes sure the command line on this machine has a client record with the given key.
   * Returns its id. Used only by the node process itself, never over the network.
   */
  registerLocalClient(publicKey: string): string {
    const clientId = randomUUID();
    this.nodeStore.transact((tx) => {
      // Only one command-line identity is valid at a time. An earlier one (its key file was
      // lost or replaced) is revoked here, or it would stay usable and could not be removed.
      for (const earlier of listLiveLocalClients(tx.db)) {
        tx.append('client.revoked', { clientId: earlier }, { actor: { kind: 'node', id: NODE_ACTOR_ID } });
      }
      tx.append(
        'client.paired',
        { clientId, name: 'This machine (command line)', publicKey, scope: 'operate', kind: 'local', codeId: null },
        { actor: { kind: 'node', id: NODE_ACTOR_ID } },
      );
    });
    return clientId;
  }

  isLiveClient(clientId: string, publicKey: string): boolean {
    const row = getClient(this.nodeStore.db, clientId);
    return row !== null && row.revoked_at === null && row.public_key === publicKey;
  }

  /** Whether phones on the same network may reach the node, as the owner last set it. */
  get lan(): boolean {
    return networkSetting(this.nodeStore.db).lan;
  }

  onNetworkChange(listener: (lan: boolean) => void): () => void {
    this.networkListeners.add(listener);
    return () => this.networkListeners.delete(listener);
  }

  onClientRevoked(listener: (clientId: string) => void): () => void {
    this.revokedListeners.add(listener);
    return () => this.revokedListeners.delete(listener);
  }

  // ---- Commands -------------------------------------------------------------------

  /**
   * Runs a command once. The events, read models, receipt and queued effects are written
   * in one transaction; a second call with the same id returns the stored receipt.
   */
  execute(client: AuthedClient, commandId: string, command: Command): Receipt {
    const def = commandDefs[command.type];
    const reject = (code: string, message: string): Receipt => ({
      commandId,
      status: 'rejected',
      error: { code, message },
    });

    const person = this.personOf(client);
    if (person === false) return reject('revoked', 'Access for this device was revoked.');
    if (person) {
      // A teammate reaches only their projects, and at node level only their own devices.
      if (def.target === 'project') {
        if (!person.projects.includes((command.payload as { projectId: string }).projectId)) return reject('project_not_found', 'There is no such project on this node.');
        if (ownerProjectCommand(command.type)) return reject('owner_only', 'Only the owner of this computer may do that.');
      } else if (!TEAM_NODE_COMMANDS.has(command.type)) {
        return reject('owner_only', 'Only the owner of this computer may do that.');
      }
      // Full access runs an agent outside the sandbox, as the owner: only the owner chooses it.
      const payload = command.payload as { agent?: { permissionMode?: string }; patch?: { permissionMode?: string } };
      if ((command.type === 'agent.add' && payload.agent?.permissionMode === 'full-access') || (command.type === 'agent.update' && payload.patch?.permissionMode === 'full-access')) {
        return reject('owner_only', 'Only the owner of this computer may give an agent full access.');
      }
    }
    // A teammate may add or end a device of their own whatever their role; a new one gets that role.
    const needed = person && (command.type === 'pairing.createCode' || command.type === 'client.revoke') ? 'view' : def.scope;
    const personId = person ? person.id : null;
    const payloadHash = createHash('sha256').update(JSON.stringify(command)).digest('hex');
    const actor: Actor = { kind: 'client', id: client.id };
    const after: (() => void)[] = [];

    /** The part every command shares: receipt lookup, scope check, the attempt, the receipt. */
    const run = <T extends NodeEventType | ProjectEventType, S>(
      store: EventStore<T, S>,
      handle: (tx: Tx<T, S>) => unknown,
    ): Receipt =>
      store.transact((tx) => {
        const stored = tx.getReceipt(commandId);
        if (stored) {
          if (stored.clientId !== client.id || stored.payloadHash !== payloadHash) {
            return reject('command_id_reused', 'This command id was already used for a different command.');
          }
          return stored.receipt;
        }
        let receipt: Receipt;
        if (!scopeAllows(client.scope, needed)) {
          receipt = reject('forbidden', `This device may not do that. It needs the "${def.scope}" permission.`);
        } else {
          try {
            receipt = { commandId, status: 'accepted', result: tx.attempt(() => handle(tx)) };
          } catch (error) {
            if (!(error instanceof CommandRejected)) throw error;
            after.length = 0;
            receipt = reject(error.code, error.message);
          }
        }
        tx.saveReceipt(command.type, { clientId: client.id, payloadHash, receipt });
        return receipt;
      });

    let receipt: Receipt;
    if (def.target === 'project') {
      const { projectId } = command.payload as { projectId: string };
      const project = getProject(this.nodeStore.db, projectId);
      if (!project) return reject('project_not_found', 'There is no such project on this node.');
      if (project.status === 'archived') return reject('project_archived', 'This project is archived.');
      if (project.status !== 'ready') return reject('project_not_ready', 'This project is still being set up.');
      const runtime = this.runtime(projectId);
      const handler = projectHandlers[command.type as ProjectCommandType] as (ctx: ProjectCtx, payload: unknown) => unknown;
      receipt = run(runtime.store, (tx) =>
        handler({ tx, actor, commandId, runtime, engines: this.engines, after, personId }, command.payload),
      );
    } else {
      const handler = this.handlers[command.type as NodeCommandType] as (ctx: Ctx, payload: unknown) => unknown;
      receipt = run(this.nodeStore, (tx) => handler({ tx, actor, commandId, personId }, command.payload));
    }
    for (const action of after) action();
    return receipt;
  }

  private createHandlers(): NodeHandlers {
    const requireProject = (tx: Tx<NodeEventType>, projectId: string) => {
      const project = getProject(tx.db, projectId);
      if (!project) throw new CommandRejected('project_not_found', 'There is no such project on this node.');
      if (project.status === 'archived') throw new CommandRejected('project_archived', 'This project is archived.');
      return project;
    };

    return {
      'project.create': ({ tx, actor, commandId }, payload) => {
        if (!isAbsolute(payload.path)) {
          throw new CommandRejected('invalid_path', 'The project folder must be given as a full path.');
        }
        let path: string;
        try {
          path = realpathSync(payload.path);
          if (!statSync(path).isDirectory()) throw new Error('not a directory');
        } catch {
          // Whatever the cause (missing, unreadable, a file), the answer to the client is the same.
          throw new CommandRejected('path_not_found', 'That folder does not exist or cannot be read.');
        }
        const existing = findActiveProjectByPath(tx.db, path);
        if (existing) {
          throw new CommandRejected('path_in_use', `That folder is already the project "${existing.name}".`);
        }
        const projectId = randomUUID();
        tx.append('project.registered', { projectId, name: payload.name, path }, { actor, commandId });
        tx.enqueue('project.init', { projectId });
        return { projectId };
      },

      'project.rename': ({ tx, actor, commandId }, payload) => {
        requireProject(tx, payload.projectId);
        tx.append('project.renamed', payload, { actor, commandId });
        return {};
      },

      'project.archive': ({ tx, actor, commandId }, payload) => {
        requireProject(tx, payload.projectId);
        tx.append('project.archived', payload, { actor, commandId });
        return {};
      },

      'pairing.createCode': ({ tx, actor, commandId, personId }, payload) => {
        // A teammate's code adds a device of theirs, which gets their role whatever is asked.
        const person = personId === null ? null : getPerson(tx.db, personId);
        const scope = person ? person.role : payload.scope;
        return this.newCode(tx, { actor, commandId }, scope, personId, PAIRING_CODE_TTL_MS);
      },

      'person.invite': ({ tx, actor, commandId }, payload) => {
        const name = payload.name.trim();
        const people = listPeople(tx.db, tx.now);
        if (people.length >= MAX_PEOPLE) throw new CommandRejected('too_many_people', `A computer can have at most ${MAX_PEOPLE} people.`);
        if (people.some((p) => p.name.toLowerCase() === name.toLowerCase())) throw new CommandRejected('name_in_use', `There is already someone named "${name}".`);
        const projects = this.checkProjects(tx, payload.projects);
        const personId = randomUUID();
        tx.append('person.added', { personId, name, role: payload.role, projects }, { actor, commandId });
        const { code, expiresAt } = this.newCode(tx, { actor, commandId }, payload.role, personId, INVITE_TTL_MS);
        tx.append('person.invited', { personId, expiresAt }, { actor, commandId });
        return { personId, code, expiresAt };
      },

      'person.reinvite': ({ tx, actor, commandId }, payload) => {
        const person = getPerson(tx.db, payload.personId);
        if (!person) throw new CommandRejected('person_not_found', 'There is no such person.');
        const { code, expiresAt } = this.newCode(tx, { actor, commandId }, person.role, person.id, INVITE_TTL_MS);
        tx.append('person.invited', { personId: person.id, expiresAt }, { actor, commandId });
        return { code, expiresAt };
      },

      'person.update': ({ tx, actor, commandId }, payload) => {
        const person = getPerson(tx.db, payload.personId);
        if (!person) throw new CommandRejected('person_not_found', 'There is no such person.');
        const projects = this.checkProjects(tx, payload.projects);
        tx.append('person.changed', { personId: person.id, role: payload.role, projects }, { actor, commandId });
        return {};
      },

      'person.remove': ({ tx, actor, commandId }, payload) => {
        const person = getPerson(tx.db, payload.personId);
        if (!person) throw new CommandRejected('person_not_found', 'There is no such person.');
        for (const clientId of personClients(tx.db, person.id)) tx.append('client.revoked', { clientId }, { actor, commandId });
        tx.append('person.removed', { personId: person.id }, { actor, commandId });
        return {};
      },

      'network.set': ({ tx, actor, commandId }, payload) => {
        if (networkSetting(tx.db).lan !== payload.lan) tx.append('network.set', payload, { actor, commandId });
        return {};
      },

      'relay.set': ({ tx, actor, commandId }, payload) => {
        const before = relaySetting(tx.db);
        if (payload.url !== null) {
          const problem = relayUrlProblem(payload.url);
          if (problem) throw new CommandRejected('bad_message', problem);
          if (!payload.secret && !before.secret) throw new CommandRejected('bad_message', 'Give the secret the relay asks of computers.');
        }
        const url = payload.url === null ? null : new URL(payload.url).origin;
        // The secret was given for one relay. Kept for another address, it would be sent there.
        if (url !== null && before.url !== null && url !== before.url && !payload.secret) {
          throw new CommandRejected('bad_message', 'A new relay address needs its secret again, so the secret is never sent somewhere it was not given for.');
        }
        if (payload.secret !== undefined && payload.secret !== before.secret) tx.append('relay.secret_set', { secret: payload.secret }, { actor, commandId });
        if (url !== before.url) tx.append('relay.set', { url }, { actor, commandId });
        return {};
      },

      'service.add': ({ tx, actor, commandId }, payload) => {
        const base = normalizeBaseUrl(payload.template, payload.baseUrl);
        if ('problem' in base) throw new CommandRejected('bad_address', base.problem);
        this.checkLabel(tx, payload.label, null);
        if (listServices(tx.db, () => false).length >= MAX_SERVICES) throw new CommandRejected('too_many_services', `A computer can keep at most ${MAX_SERVICES} services.`);
        const serviceId = randomUUID();
        this.sealKey(serviceId, base.url, payload.key);
        tx.append('service.added', { serviceId, template: payload.template, label: payload.label, baseUrl: base.url }, { actor, commandId });
        tx.append('service.key_set', { serviceId }, { actor, commandId });
        return { serviceId };
      },

      'service.edit': ({ tx, actor, commandId }, payload) => {
        const service = getService(tx.db, payload.serviceId);
        if (!service) throw new CommandRejected('service_not_found', 'There is no such service.');
        const base = normalizeBaseUrl(service.template, payload.baseUrl);
        if ('problem' in base) throw new CommandRejected('bad_address', base.problem);
        this.checkLabel(tx, payload.label, service.id);
        // A key is sealed for one address. Pointing a kept key at another would send it there.
        if (base.url !== service.baseUrl && payload.key === undefined) {
          throw new CommandRejected('key_needed', 'A new address needs the key again, so a key is never sent somewhere it was not given for.');
        }
        if (payload.key !== undefined) this.sealKey(service.id, base.url, payload.key);
        if (base.url !== service.baseUrl || payload.label !== service.label) {
          tx.append('service.edited', { serviceId: service.id, label: payload.label, baseUrl: base.url }, { actor, commandId });
        }
        if (payload.key !== undefined) tx.append('service.key_set', { serviceId: service.id }, { actor, commandId });
        return {};
      },

      'service.remove': ({ tx, actor, commandId }, { serviceId }) => {
        if (!getService(tx.db, serviceId)) throw new CommandRejected('service_not_found', 'There is no such service.');
        tx.append('service.removed', { serviceId }, { actor, commandId });
        this.sealed.remove(serviceRef(serviceId));
        return {};
      },

      'service.grant': ({ tx, actor, commandId }, payload) => {
        if (!getService(tx.db, payload.serviceId)) throw new CommandRejected('service_not_found', 'There is no such service.');
        const project = requireProject(tx, payload.projectId);
        if (payload.allowed && !this.runtime(project.id).state.agents.some((a) => a.id === payload.agentId && !a.removed)) {
          throw new CommandRejected('agent_not_found', 'There is no such agent in that project.');
        }
        const has = grantedServices(tx.db, payload.projectId, payload.agentId).some((g) => g.id === payload.serviceId);
        if (has !== payload.allowed) tx.append('service.granted', payload, { actor, commandId });
        return {};
      },

      'toolserver.add': ({ tx, actor, commandId }, payload) => {
        const target = this.toolServerTarget(payload);
        if ('problem' in target) throw new CommandRejected('bad_server', target.problem);
        const label = payload.label.trim();
        if (listToolServers(tx.db, () => false).some((s) => s.label.toLowerCase() === label.toLowerCase())) throw new CommandRejected('label_in_use', `There is already a tool server named "${label}".`);
        if (listToolServers(tx.db, () => false).length >= MAX_TOOL_SERVERS) throw new CommandRejected('too_many_servers', `A computer can keep at most ${MAX_TOOL_SERVERS} tool servers.`);
        const serverId = randomUUID();
        const state = this.sealed.state;
        if (state.state === 'lost') throw new CommandRejected('store_lost', state.reason);
        if (payload.key !== undefined && target.url !== null) this.sealed.set(toolServerRef(serverId), target.url, payload.key);
        if (target.command.length > 0) this.sealed.set(toolCommandRef(serverId), 'local', JSON.stringify(target.command));
        tx.append('toolserver.added', { serverId, kind: payload.kind, label, command: maskCommand(target.command).shown, url: target.url }, { actor, commandId });
        if (payload.key !== undefined && target.url !== null) tx.append('toolserver.key_set', { serverId }, { actor, commandId });
        return { serverId };
      },

      'toolserver.remove': ({ tx, actor, commandId }, { serverId }) => {
        if (!getToolServer(tx.db, serverId)) throw new CommandRejected('server_not_found', 'There is no such tool server.');
        tx.append('toolserver.removed', { serverId }, { actor, commandId });
        this.sealed.remove(toolServerRef(serverId));
        this.sealed.remove(toolCommandRef(serverId));
        return {};
      },

      'toolserver.grant': ({ tx, actor, commandId }, payload) => {
        if (!getToolServer(tx.db, payload.serverId)) throw new CommandRejected('server_not_found', 'There is no such tool server.');
        const project = requireProject(tx, payload.projectId);
        if (payload.allowed && !this.runtime(project.id).state.agents.some((a) => a.id === payload.agentId && !a.removed)) {
          throw new CommandRejected('agent_not_found', 'There is no such agent in that project.');
        }
        const has = grantedToolServers(tx.db, payload.projectId, payload.agentId).some((s) => s.id === payload.serverId);
        if (has !== payload.allowed) tx.append('toolserver.granted', payload, { actor, commandId });
        return {};
      },

      'skill.add': ({ tx, actor, commandId }, payload) => {
        this.checkSkillName(tx, payload.name, null);
        if (listSkills(tx.db).length >= MAX_SKILLS) throw new CommandRejected('too_many_skills', `A computer can keep at most ${MAX_SKILLS} skills.`);
        const skillId = randomUUID();
        tx.append('skill.added', { skillId, ...payload }, { actor, commandId });
        return { skillId };
      },

      'skill.edit': ({ tx, actor, commandId }, payload) => {
        const skill = getSkill(tx.db, payload.skillId);
        if (!skill) throw new CommandRejected('skill_not_found', 'There is no such skill.');
        this.checkSkillName(tx, payload.name, skill.id);
        if (skill.name !== payload.name || skill.description !== payload.description || skill.body !== payload.body) tx.append('skill.edited', payload, { actor, commandId });
        return {};
      },

      'skill.remove': ({ tx, actor, commandId }, { skillId }) => {
        if (!getSkill(tx.db, skillId)) throw new CommandRejected('skill_not_found', 'There is no such skill.');
        tx.append('skill.removed', { skillId }, { actor, commandId });
        return {};
      },

      'skill.grant': ({ tx, actor, commandId }, payload) => {
        if (payload.skill.startsWith('mine:') && !getSkill(tx.db, payload.skill.slice('mine:'.length))) throw new CommandRejected('skill_not_found', 'There is no such skill.');
        const project = requireProject(tx, payload.projectId);
        if (payload.allowed && !this.runtime(project.id).state.agents.some((a) => a.id === payload.agentId && !a.removed)) {
          throw new CommandRejected('agent_not_found', 'There is no such agent in that project.');
        }
        const has = grantedSkills(tx.db, payload.projectId, payload.agentId).includes(payload.skill);
        if (has !== payload.allowed) tx.append('skill.granted', payload, { actor, commandId });
        return {};
      },

      'engine.signin_set': (_ctx, payload) => {
        const adapter = this.engines.get(payload.engine);
        if (!adapter?.signIn?.kindOf) throw new CommandRejected('engine_not_found', 'Warsha cannot keep a sign-in for that engine.');
        if (payload.value === null) {
          this.sealed.remove(engineSignInRef(adapter.id));
        } else {
          if (!adapter.signIn.kindOf(payload.value)) {
            throw new CommandRejected('bad_key', `That is not an API key or a sign-in token for ${adapter.name}. A key starts with sk-ant-api, a token from "claude setup-token" with sk-ant-oat.`);
          }
          const state = this.sealed.state;
          if (state.state === 'lost') throw new CommandRejected('store_lost', state.reason);
          this.sealed.set(engineSignInRef(adapter.id), adapter.id, payload.value.trim());
        }
        void this.engines.checkSignIn(adapter.id);
        return {};
      },

      'engine.signin_open': (_ctx, payload) => {
        const adapter = this.engines.get(payload.engine);
        if (!adapter?.signIn) throw new CommandRejected('engine_not_found', 'Warsha cannot open a sign-in for that engine.');
        if (!this.engines.infoOf(adapter.id)?.installed) throw new CommandRejected('engine_missing', `${adapter.name} is not installed on this computer.`);
        const problem = openTerminal(adapter.signIn.login, (failed) => this.log(`The sign-in window for ${adapter.name} failed: ${failed}`));
        if (problem) throw new CommandRejected('no_terminal', `${problem} Run "${adapter.signIn.login.join(' ')}" in a terminal yourself.`);
        this.watchSignIn(adapter.id);
        return {};
      },

      'engine.check': () => {
        void this.engines.detect();
        return {};
      },

      'notifications.set': ({ tx, actor, commandId }, payload) => {
        const notifications = { ...notificationSetting(tx.db), ...payload };
        tx.append('notifications.set', { notifications }, { actor, commandId });
        return {};
      },

      'push.subscribe': ({ tx, actor, commandId }, payload) => {
        if (actor.kind !== 'client') throw new CommandRejected('bad_message', 'Only a paired device can receive notifications.');
        if (!isNoticeEndpoint(payload.endpoint)) {
          throw new CommandRejected('bad_message', "That address is not a browser maker's push service or a UnifiedPush server on the internet.");
        }
        tx.append('push.subscribed', { clientId: actor.id, ...payload }, { actor, commandId });
        return {};
      },

      'push.unsubscribe': ({ tx, actor, commandId }) => {
        if (actor.kind === 'client' && hasPushSubscription(tx.db, actor.id)) {
          tx.append('push.unsubscribed', { clientId: actor.id }, { actor, commandId });
        }
        return {};
      },

      'client.revoke': ({ tx, actor, commandId, personId }, payload) => {
        const target = getClient(tx.db, payload.clientId);
        // A teammate may end only a device of their own; to them, others do not exist.
        if (!target || (personId !== null && target.person_id !== personId)) throw new CommandRejected('unknown_client', 'There is no such device.');
        if (target.kind === 'local') {
          throw new CommandRejected('cannot_revoke_local', "This machine's own access cannot be revoked.");
        }
        if (target.revoked_at === null) tx.append('client.revoked', payload, { actor, commandId });
        return {};
      },
    };
  }

  // ---- Side effects ---------------------------------------------------------------

  /**
   * Creates a project's database and its first event. Safe to repeat: the first event has
   * a fixed id, so a second run after a crash adds nothing.
   */
  private initProject(projectId: string): (tx: Tx<NodeEventType>) => void {
    const store = this.runtime(projectId).store;
    const eventId = `${projectId}:created`;
    store.transact((tx) => {
      if (tx.hasEvent(eventId)) return;
      tx.append(
        'project.created',
        { projectId, stages: [...DEFAULT_STAGES] },
        { actor: { kind: 'node', id: NODE_ACTOR_ID }, id: eventId },
      );
    });
    return (tx) => {
      tx.append('project.ready', { projectId }, { actor: { kind: 'node', id: NODE_ACTOR_ID } });
    };
  }

  /** The running side of one project, opened on first use and kept until the node stops. */
  runtime(projectId: string): ProjectRuntime {
    let runtime = this.runtimes.get(projectId);
    if (!runtime) {
      const project = getProject(this.nodeStore.db, projectId);
      if (!project) throw new Error(`Project ${projectId} is not registered.`);
      const store = openProjectStore(files.projectDb(this.dataDir, projectId), {
        projectId,
        ownerId: this.ownerId,
        now: this.now,
      });
      const topic: Topic = `project:${projectId}`;
      store.onCommit((events) => {
        for (const event of events) {
          for (const sink of this.sinks.get(topic) ?? []) sink.event(topic, event);
          // A removed webhook's secret goes with it.
          if (event.type === 'trigger.removed') this.sealed.remove(secretRef(event.payload.triggerId));
        }
        this.notify(projectId, events);
      });
      runtime = new ProjectRuntime({
        projectId,
        projectPath: project.path,
        dataDir: this.dataDir,
        store,
        engines: this.engines,
        health: this.health,
        toolUrl: () => this.toolUrl,
        services: this.brokerFor(projectId),
        toolServers: (agentId) => grantedToolServers(this.nodeStore.db, projectId, agentId).map((s) => ({ ...s, command: this.realCommand(s) })),
        skills: {
          granted: (agentId) => grantedSkills(this.nodeStore.db, projectId, agentId),
          mine: (skillId) => getSkill(this.nodeStore.db, skillId),
        },
        browser: { available: () => this.browsers.available() !== null, tool: (p, a, name, args) => this.browsers.tool(p, a, name, args) },
        typing: (typing) => {
          const topic = liveTopic(projectId);
          for (const sink of this.sinks.get(topic) ?? []) sink.snapshot(topic, 0, typing);
        },
        log: this.log,
        minuteMs: this.minuteMs,
      });
      this.runtimes.set(projectId, runtime);
    }
    return runtime;
  }

  /** Finds the agent turn a tool-server token belongs to. */
  resolveAgentToken(token: string): { runtime: ProjectRuntime; context: ToolContext } | null {
    for (const runtime of this.runtimes.values()) {
      const context = runtime.resolveToken(token);
      if (context) return { runtime, context };
    }
    return null;
  }

  /** A one-off read. The payload is checked against the query's schema first. */
  async query(client: AuthedClient, type: string, payload: unknown): Promise<Result<{ data: unknown }>> {
    const bad = (message: string): Result<{ data: unknown }> => ({ ok: false, code: 'bad_message', message });
    if (!Object.hasOwn(queryDefs, type)) return bad(`Unknown query "${type}".`);
    const def = queryDefs[type as QueryType];
    if (!scopeAllows(client.scope, def.scope)) return bad('This device may not read that.');
    const parsed = def.payload.safeParse(payload);
    if (!parsed.success) return bad(z.prettifyError(parsed.error));
    const person = this.personOf(client);
    if (person === false) return bad('Access for this device was revoked.');
    if (person) {
      const projectId = (parsed.data as { projectId?: unknown }).projectId;
      if (typeof projectId === 'string') {
        if (!person.projects.includes(projectId)) return { ok: false, code: 'unknown_topic', message: 'There is no such project.' };
        if (OWNER_PROJECT_QUERIES.has(type)) return bad('Only the owner of this computer may read that.');
      } else if (!TEAM_NODE_QUERIES.has(type)) {
        return bad('Only the owner of this computer may read that.');
      }
    }
    if (type === 'relay.status') {
      const setting = relaySetting(this.nodeStore.db);
      const status = this.relay.status();
      return {
        ok: true,
        data: {
          url: setting.url,
          state: status.state,
          reason: status.state === 'connecting' || status.state === 'refused' ? status.reason : null,
          nodeKey: this.nodeKey,
          hasSecret: setting.secret !== '',
          route: this.relay.route(),
        },
      };
    }
    if (type === 'service.test') {
      const input = queryDefs['service.test'].payload.parse(payload);
      if ('serviceId' in input) {
        const service = getService(this.nodeStore.db, input.serviceId);
        if (!service) return bad('There is no such service.');
        const key = this.sealed.open(serviceRef(service.id), service.baseUrl);
        const result = key === null ? { ok: false, detail: 'No key is set, or it cannot be opened. Enter the key again.' } : await testKey(service.template, service.baseUrl, key);
        this.nodeStore.transact((tx) => {
          if (getService(tx.db, service.id)) tx.append('service.checked', { serviceId: service.id, ...result }, { actor: { kind: 'client', id: client.id } });
        });
        return { ok: true, data: result };
      }
      const base = normalizeBaseUrl(input.template, input.baseUrl);
      if ('problem' in base) return { ok: true, data: { ok: false, detail: base.problem } };
      return { ok: true, data: await testKey(input.template, base.url, input.key) };
    }
    if (type === 'toolserver.test') {
      const input = queryDefs['toolserver.test'].payload.parse(payload);
      if ('serverId' in input) {
        const server = getToolServer(this.nodeStore.db, input.serverId);
        if (!server) return bad('There is no such tool server.');
        const key = server.url !== null && this.sealed.has(toolServerRef(server.id)) ? this.sealed.open(toolServerRef(server.id), server.url) : null;
        const result = await this.probeToolServer({ command: this.realCommand(server), url: server.url }, key);
        this.nodeStore.transact((tx) => {
          if (getToolServer(tx.db, server.id)) tx.append('toolserver.checked', { serverId: server.id, ok: result.ok, detail: result.detail.slice(0, 300), tools: result.tools }, { actor: { kind: 'client', id: client.id } });
        });
        return { ok: true, data: result };
      }
      const target = this.toolServerTarget(input);
      if ('problem' in target) return { ok: true, data: { ok: false, detail: target.problem, tools: [], sandboxed: false } };
      return { ok: true, data: await this.probeToolServer(target, input.key ?? null) };
    }
    if (type === 'node.network') {
      return { ok: true, data: { lan: this.lan, ...this.networkStatus() } };
    }
    if (type === 'ports.list') {
      const open = await listeningPorts([...this.ownPorts(), ...this.ports.ownPorts()], this.portRoots());
      return { ok: true, data: { ports: open.map((p) => ({ ...p, forwarded: this.ports.forwarded(p.port) })) } };
    }
    if (type === 'ports.open') {
      const { port, host } = queryDefs['ports.open'].payload.parse(payload);
      const status = this.networkStatus();
      if (!this.lan || !status.running) return { ok: false, code: 'bad_message', message: 'Turn on access from the Wi-Fi first, under Devices.' };
      if (!['127.0.0.1', 'localhost', ...status.addresses].includes(host)) return bad('That is not an address of this computer.');
      const target = (await listeningPorts([...this.ownPorts(), ...this.ports.ownPorts()], this.portRoots())).find((p) => p.port === port);
      if (!target) return bad(`No dev server of your projects listens on port ${port}.`);
      if (target.blocked) return bad(target.blocked === 'database' ? 'Databases are never forwarded.' : target.blocked === 'debugger' ? 'Debuggers and notebooks are never forwarded.' : 'Browsers and coding engines are never forwarded.');
      return { ok: true, data: await this.ports.open(target, client.id, host) };
    }
    if (type === 'ports.openRemote' || type === 'shares.create') {
      const relayUrl = relaySetting(this.nodeStore.db).url;
      const route = this.relay.route();
      if (!relayUrl || !route) return { ok: false, code: 'bad_message', message: 'Connect this computer to a relay first, under Devices.' };
      const { port } = queryDefs[type].payload.parse(payload);
      const target = (await listeningPorts([...this.ownPorts(), ...this.ports.ownPorts()], this.portRoots())).find((p) => p.port === port);
      if (!target) return bad(`No dev server of your projects listens on port ${port}.`);
      if (target.blocked) return bad(target.blocked === 'database' ? 'Databases are never forwarded.' : target.blocked === 'debugger' ? 'Debuggers and notebooks are never forwarded.' : 'Browsers and coding engines are never forwarded.');
      if (type === 'ports.openRemote') return { ok: true, data: this.relayPreviews.open(target, client.id, relayUrl, route) };
      const { minutes } = queryDefs['shares.create'].payload.parse(payload);
      return { ok: true, data: this.relayPreviews.share(target, minutes, relayUrl, route, client.id) };
    }
    if (type === 'browser.list') {
      const found = this.browsers.available();
      const agents = new Map<string, { name: string; role: AgentRole }>();
      for (const runtime of this.runtimes.values()) for (const agent of runtime.store.state.agents) agents.set(agent.id, { name: agent.name, role: agent.role });
      return {
        ok: true,
        data: {
          available: found?.name ?? null,
          browsers: this.browsers.list().filter((b) => !person || person.projects.includes(b.projectId)).map((b) => ({ ...b, agentName: agents.get(b.agentId)?.name ?? null, agentRole: agents.get(b.agentId)?.role ?? null })),
        },
      };
    }
    if (type === 'browser.input') {
      const { projectId, agentId, input } = queryDefs['browser.input'].payload.parse(payload);
      try {
        await this.browsers.input(projectId, agentId, OwnerInput.parse(input));
      } catch (error) {
        return bad(error instanceof Error ? error.message : String(error));
      }
      return { ok: true, data: {} };
    }
    if (type === 'browser.close') {
      const { projectId, agentId } = queryDefs['browser.close'].payload.parse(payload);
      await this.browsers.close(projectId, agentId);
      return { ok: true, data: {} };
    }
    if (type === 'shares.list') {
      return { ok: true, data: { shares: this.relayPreviews.shares(relaySetting(this.nodeStore.db).url, this.relay.route()) } };
    }
    if (type === 'shares.revoke') {
      this.relayPreviews.revokeShare(queryDefs['shares.revoke'].payload.parse(payload).id);
      return { ok: true, data: {} };
    }
    if (type === 'ports.close') {
      const { port } = queryDefs['ports.close'].payload.parse(payload);
      await this.ports.close(port);
      this.relayPreviews.closePort(port);
      return { ok: true, data: {} };
    }
    if (type === 'push.config') {
      return { ok: true, data: { publicKey: this.vapid.publicKey, subscribed: hasPushSubscription(this.nodeStore.db, client.id) } };
    }
    if (!('projectId' in parsed.data)) return bad(`Unknown query "${type}".`);
    const project = getProject(this.nodeStore.db, parsed.data.projectId);
    if (!project || project.status !== 'ready') return { ok: false, code: 'unknown_topic', message: 'There is no such project.' };
    const runtime = this.runtime(project.id);
    if (type === 'trigger.secret') {
      const { projectId, triggerId } = queryDefs['trigger.secret'].payload.parse(payload);
      const project = getProject(this.nodeStore.db, projectId);
      if (!project || project.status !== 'ready') return bad('There is no such project.');
      const runtime = this.runtime(projectId);
      const trigger = runtime.state.triggers.find((t) => t.id === triggerId);
      if (!trigger?.hook) return bad('That trigger is not a webhook.');
      if (this.sealed.state.state === 'lost') return bad(this.sealed.state.reason);
      const secret = randomBytes(24).toString('base64url');
      this.sealed.set(secretRef(triggerId), trigger.hook.id, secret);
      runtime.store.transact((tx) => tx.append('trigger.secret_set', { triggerId }, { actor: { kind: 'client', id: client.id } }));
      return { ok: true, data: { secret } };
    }
    if (type === 'memory.search') {
      const { query } = queryDefs['memory.search'].payload.parse(payload);
      return { ok: true, data: { noteIds: searchNotes(runtime.store.db, query) } };
    }
    if (type === 'memory.export') {
      const markdown = memoryMarkdown(runtime.store.state, project.name, new Date().toISOString());
      return { ok: true, data: { fileName: exportFileName(project.name), markdown } };
    }
    if (type === 'task.preview' && 'taskId' in parsed.data) {
      const found = runtime.previewFolder(parsed.data.taskId);
      if (!found.folder) return { ok: true, data: { available: false, note: found.note, url: null, pages: [], expiresAt: null } };
      const pages = Previews.pages(found.folder);
      if (pages.length === 0) {
        return { ok: true, data: { available: false, note: 'There is no HTML page in this task\'s folder yet.', url: null, pages: [], expiresAt: null } };
      }
      const link = this.previews.open(found.folder, client.id);
      return { ok: true, data: { available: true, note: null, url: link.path, pages, expiresAt: link.expiresAt } };
    }
    if (type === 'task.diff') {
      const { taskId, turnId } = queryDefs['task.diff'].payload.parse(payload);
      return { ok: true, data: await runtime.diff(taskId, turnId) };
    }
    if (type === 'files.list') {
      const { taskId } = queryDefs['files.list'].payload.parse(payload);
      return { ok: true, data: await runtime.listFiles(taskId) };
    }
    if (type === 'skills.project') return { ok: true, data: runtime.projectSkills() };
    if (type === 'files.read') {
      const { taskId, path } = queryDefs['files.read'].payload.parse(payload);
      return { ok: true, data: await runtime.readFile(taskId, path) };
    }
    if (type === 'thread.items') {
      const { threadId, limit } = queryDefs['thread.items'].payload.parse(payload);
      return { ok: true, data: runtime.threadItems(threadId, limit) };
    }
    return bad(`Unknown query "${type}".`);
  }

  /** Connects to the relay the owner set, or leaves it. */
  applyRelay(): void {
    const setting = relaySetting(this.nodeStore.db);
    // Leaving the relay ends every preview and share link made through it.
    if (!setting.url) this.relayPreviews.closeAll();
    this.relay.set(setting.url, setting.secret);
  }

  /** Folders a dev server may run in to be offered as a preview: projects and task folders. */
  private portRoots(): string[] {
    const roots = listProjects(this.nodeStore.db)
      .filter((p) => p.status !== 'archived')
      .map((p) => p.path);
    roots.push(files.worktreesDir(this.dataDir));
    return roots.map((root) => {
      try {
        return realpathSync(root);
      } catch {
        return root;
      }
    });
  }

  /** Sends push notices for what happened, to every device that may still hear of it. */
  private notify(projectId: string, events: readonly AnyEvent[]): void {
    const runtime = this.runtimes.get(projectId);
    const project = getProject(this.nodeStore.db, projectId);
    if (!runtime || !project) return;
    const wanted = notificationSetting(this.nodeStore.db);
    const notices = events.map((event) => noticeFor(event, runtime.state, project.name)).filter((n) => n !== null && wanted[n.kind]);
    if (notices.length === 0) return;
    const targets = pushTargets(this.nodeStore.db, projectId);
    for (const notice of notices) {
      const payload = JSON.stringify({ title: notice!.title, body: notice!.body, route: notice!.route, tag: notice!.tag });
      for (const target of targets) {
        this.track(
          this.sendPush(target, payload, this.vapid).then(
            ({ gone }) => {
              if (gone && !this.closed) {
                this.nodeStore.transact((tx) => {
                  if (hasPushSubscription(tx.db, target.client_id)) {
                    tx.append('push.unsubscribed', { clientId: target.client_id }, { actor: { kind: 'node', id: NODE_ACTOR_ID } });
                  }
                });
              }
            },
            (error: unknown) => this.log(`A push notice could not be sent: ${error instanceof Error ? error.message : String(error)}`),
          ),
        );
      }
    }
  }

  private track(work: Promise<void>): void {
    this.pending.add(work);
    void work.finally(() => this.pending.delete(work));
  }

  /** Resolves when the given project has nothing running and nothing queued. For tests. */
  async settled(projectId: string): Promise<void> {
    await this.outbox.idle();
    await this.runtime(projectId).settled();
    await Promise.allSettled([...this.pending]);
  }

  // ---- Subscriptions --------------------------------------------------------------

  private publishNodeEvents(events: NodeEvent[]): void {
    for (const event of events) {
      if (event.type === 'client.revoked') {
        this.previews.revoke(event.payload.clientId);
        void this.ports.revoke(event.payload.clientId);
        this.relayPreviews.revoke(event.payload.clientId);
        for (const listener of this.revokedListeners) listener(event.payload.clientId);
      }
      if (event.type === 'project.archived') {
        // An archived project takes no commands, so nothing could stop its agents later: they stop now.
        const runtime = this.runtimes.get(event.payload.projectId);
        this.runtimes.delete(event.payload.projectId);
        void runtime?.close().catch((error: unknown) => this.log(`Could not stop an archived project: ${error instanceof Error ? error.message : String(error)}`));
      }
      if (event.type === 'network.set') for (const listener of this.networkListeners) listener(event.payload.lan);
      if (event.type === 'relay.set' || event.type === 'relay.secret_set') this.applyRelay();
      if (event.type === 'person.changed') {
        // Their devices reconnect, and come back seeing what they may see now.
        for (const clientId of personClients(this.nodeStore.db, event.payload.personId)) for (const listener of this.accessListeners) listener(clientId);
      }
      if (isPrivate(event)) continue;
      for (const sink of this.sinks.get('node') ?? []) if (!this.teamNodeSinks.has(sink)) sink.event('node', event);
    }
    // A teammate's view is cut from the whole, so it is sent whole again, once per batch.
    if (events.some((e) => !isPrivate(e))) {
      const seq = this.nodeStore.lastSeq();
      for (const [sink, client] of this.teamNodeSinks) {
        const current = this.currentClient(client.id);
        if (current) sink.snapshot('node', seq, this.nodeState(current));
      }
    }
  }

  /** The node as a client may see it: whole for the owner, cut to their projects for a teammate. */
  nodeState(client?: AuthedClient): NodeState {
    const person = client ? this.personOf(client) : null;
    if (person) return this.teamState(person);
    return {
      nodeId: this.nodeId,
      name: hostname(),
      projects: listProjects(this.nodeStore.db),
      clients: listClients(this.nodeStore.db),
      network: networkSetting(this.nodeStore.db),
      relay: { url: relaySetting(this.nodeStore.db).url },
      notifications: notificationSetting(this.nodeStore.db),
      services: listServices(this.nodeStore.db, (id) => this.sealed.has(serviceRef(id))),
      skills: listSkills(this.nodeStore.db),
      toolServers: listToolServers(this.nodeStore.db, (id) => this.sealed.has(toolServerRef(id))),
      skillGrants: listSkillGrants(this.nodeStore.db),
      sealed: { protection: 'key-file', lost: this.sealed.state.state === 'lost' ? this.sealed.state.reason : null },
      people: listPeople(this.nodeStore.db, new Date(this.now()).toISOString()),
      you: { personId: null },
    };
  }

  /**
   * A teammate's view: their projects, their own devices, and the names and roles of the people
   * they share a project with. Keys, tool servers, skills and other people's devices are left out.
   */
  private teamState(person: Person): NodeState {
    const mine = new Set(person.projects);
    const everyone = listPeople(this.nodeStore.db, new Date(this.now()).toISOString());
    return {
      nodeId: this.nodeId,
      name: hostname(),
      projects: listProjects(this.nodeStore.db).filter((p) => mine.has(p.id)),
      clients: listClients(this.nodeStore.db).filter((c) => c.personId === person.id),
      network: networkSetting(this.nodeStore.db),
      relay: { url: relaySetting(this.nodeStore.db).url },
      notifications: notificationSetting(this.nodeStore.db),
      services: [],
      skills: [],
      toolServers: [],
      skillGrants: [],
      sealed: { protection: 'key-file', lost: null },
      people: everyone
        .filter((p) => p.id === person.id || p.projects.some((id) => mine.has(id)))
        .map((p) => ({ ...p, projects: p.projects.filter((id) => mine.has(id)), inviteExpiresAt: null, lastSeenAt: p.id === person.id ? p.lastSeenAt : null })),
      you: { personId: person.id },
    };
  }

  /** A one-time code; with a person it joins a device as them. Returns the code once. */
  private newCode(tx: Tx<NodeEventType>, meta: { actor: Actor; commandId: string }, scope: ClientScope, personId: string | null, ttlMs: number): { code: string; scope: ClientScope; expiresAt: string } {
    const code = newPairingCode();
    const expiresAt = new Date(Date.parse(tx.now) + ttlMs).toISOString();
    tx.append('pairing.code_created', { codeId: randomUUID(), codeHash: hashPairingCode(this.pairingSecret, code), scope, expiresAt, personId }, meta);
    return { code, scope, expiresAt };
  }

  /** The projects a person is given: each one on this node and not archived, each once. */
  private checkProjects(tx: Tx<NodeEventType>, projects: string[]): string[] {
    const unique = [...new Set(projects)];
    for (const id of unique) {
      const project = getProject(tx.db, id);
      if (!project || project.status === 'archived') throw new CommandRejected('project_not_found', 'There is no such project on this node.');
    }
    return unique;
  }

  private checkLabel(tx: Tx<NodeEventType>, label: string, selfId: string | null): void {
    const taken = listServices(tx.db, () => false).some((s) => s.id !== selfId && s.label.toLowerCase() === label.trim().toLowerCase());
    if (taken) throw new CommandRejected('label_in_use', `There is already a service named "${label}".`);
  }

  /** A local server's command, or a remote server's address, checked; or why it is refused. */
  private toolServerTarget(input: { kind: 'local' | 'remote'; command: string; url: string; key?: string | undefined }): { command: string[]; url: string | null } | { problem: string } {
    if (input.kind === 'local') {
      if (input.key !== undefined || input.url !== '') return { problem: 'A server on this computer has a command, not an address or a key.' };
      const split = splitCommand(input.command);
      return 'problem' in split ? split : { command: split.argv, url: null };
    }
    if (input.command !== '') return { problem: 'A remote server has an address, not a command.' };
    const base = normalizeBaseUrl('custom', input.url);
    return 'problem' in base ? base : { command: [], url: base.url };
  }

  /** A local server's real command, from the sealed store; empty when it cannot be opened. */
  private realCommand(server: { id: string; kind: 'local' | 'remote' }): string[] {
    if (server.kind !== 'local') return [];
    const sealed = this.sealed.has(toolCommandRef(server.id)) ? this.sealed.open(toolCommandRef(server.id), 'local') : null;
    try {
      const argv = sealed === null ? null : (JSON.parse(sealed) as unknown);
      return Array.isArray(argv) && argv.every((a) => typeof a === 'string') ? argv : [];
    } catch {
      return [];
    }
  }

  /**
   * Runs a probe of a tool server. A local one starts in a sandbox when this computer has one.
   * What it says goes to every device, so the secrets of its command are taken out first.
   */
  private async probeToolServer(target: { command: string[]; url: string | null }, key: string | null): Promise<ProbeResult & { sandboxed: boolean }> {
    if (target.url !== null) return { ...(await probeRemote(target.url, key)), sandboxed: false };
    if (target.command.length === 0) return { ok: false, detail: 'Its command cannot be opened. Remove it and add it again.', tools: [], sandboxed: false };
    const result = await this.runLocalProbe(target.command);
    return { ...result, detail: withoutSecrets(result.detail, maskCommand(target.command).secrets) };
  }

  private async runLocalProbe(command: string[]): Promise<ProbeResult & { sandboxed: boolean }> {
    const sandboxed = this.engines.sandbox.available;
    const cwd = mkdtempSync(join(tmpdir(), 'warsha-tool-test-'));
    try {
      const sandbox = sandboxed ? { policy: { writable: [cwd], hidden: [this.dataDir], readable: [] }, bwrap: 'bwrap' } : null;
      return { ...(await probeLocal(command, { cwd, sandbox })), sandboxed };
    } finally {
      // On Windows the folder can stay busy for a moment after the server stops; a folder left
      // in the temporary folder must not turn a working server into a failed test.
      try {
        rmSync(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      } catch {
        // Left for the system to clear.
      }
    }
  }

  /**
   * The remote tool server an agent's call is for, with its key: only for a token of a running
   * turn, and only when that agent was given the server.
   */
  remoteToolServer(token: string, serverId: string): { url: string; key: string | null } | null {
    const caller = this.resolveAgentToken(token);
    if (!caller) return null;
    const server = grantedToolServers(this.nodeStore.db, caller.runtime.projectId, caller.context.agentId).find((s) => s.id === serverId);
    if (!server || server.kind !== 'remote' || server.url === null) return null;
    return { url: server.url, key: this.sealed.has(toolServerRef(server.id)) ? this.sealed.open(toolServerRef(server.id), server.url) : null };
  }

  private checkSkillName(tx: Tx<NodeEventType>, name: string, selfId: string | null): void {
    const taken = listSkills(tx.db).some((s) => s.id !== selfId && s.name.toLowerCase() === name.trim().toLowerCase());
    if (taken) throw new CommandRejected('name_in_use', `There is already a skill named "${name}".`);
  }

  private sealKey(serviceId: string, baseUrl: string, key: string): void {
    const state = this.sealed.state;
    if (state.state === 'lost') throw new CommandRejected('store_lost', state.reason);
    this.sealed.set(serviceRef(serviceId), baseUrl, key);
  }

  /** The broker, for one project: what an agent may use, and one call with the key added. */
  private brokerFor(projectId: string): ServiceBroker {
    return {
      granted: (agentId) => grantedServices(this.nodeStore.db, projectId, agentId),
      // Takes the id the runtime resolved, never a name: the grant is checked again here.
      call: async (agentId, serviceId, method, path, body) => {
        const service = grantedServices(this.nodeStore.db, projectId, agentId).find((s) => s.id === serviceId);
        if (!service) throw new Rejected('service_not_granted', 'You may not use that service.');
        const target = resolvePath(service.baseUrl, path);
        if ('problem' in target) throw new Rejected('bad_path', target.problem);
        const key = this.sealed.open(serviceRef(service.id), service.baseUrl);
        if (key === null) throw new Rejected('no_key', `The key for ${service.label} is missing. Ask the owner to enter it again.`);
        let status: number | null = null;
        try {
          const response = await sendRequest(service.template, key, target.url, method, body);
          status = response.status;
          return { service: service.label, ...response };
        } catch (error) {
          const reason = error instanceof Error ? (error.name === 'TimeoutError' ? 'it did not answer in 30 seconds' : error.message) : String(error);
          throw new Rejected('service_unreachable', `${service.label} could not be reached: ${reason}.`);
        } finally {
          if (!this.closed) {
            this.nodeStore.transact((tx) => {
              if (getService(tx.db, service.id)) {
                tx.append('service.used', { serviceId: service.id, projectId, agentId, method, path: path.slice(0, 300), status }, { actor: { kind: 'agent', id: agentId } });
              }
            });
          }
        }
      },
    };
  }

  /**
   * Starts delivering a topic to `sink`. With `afterSeq` the client is caught up with the
   * events it missed; without it, or when it is too far behind, it gets a full snapshot.
   */
  subscribe(topic: Topic, afterSeq: number | undefined, sink: Sink, client?: AuthedClient): Result<{ unsubscribe: () => void }> {
    const person = client ? this.personOf(client) : null;
    if (person === false) return { ok: false, code: 'revoked', message: 'Access for this device was revoked.' };
    // A teammate's project or browser outside their projects is answered as if it did not exist.
    const hidden = (projectId: string) => person !== null && !person.projects.includes(projectId);
    if (topic.startsWith('browser:')) {
      const [, projectId = '', agentId = ''] = topic.split(':');
      if (hidden(projectId)) return { ok: false, code: 'unknown_topic', message: 'There is no such agent to watch.' };
      const project = getProject(this.nodeStore.db, projectId);
      if (!project || project.status !== 'ready' || !this.runtime(projectId).store.state.agents.some((a) => a.id === agentId)) {
        return { ok: false, code: 'unknown_topic', message: 'There is no such agent to watch.' };
      }
      // Pictures, not events: each one replaces the last, so none is stored or replayed.
      const unsubscribe = this.browsers.watch(projectId, agentId, (view) => sink.snapshot(topic, 0, view));
      return { ok: true, unsubscribe };
    }
    if (topic.startsWith('live:')) {
      // Words being written: whoever may follow the project may watch them. None is stored or replayed.
      const projectId = topic.slice('live:'.length);
      const project = getProject(this.nodeStore.db, projectId);
      if (!project || project.status !== 'ready' || hidden(projectId)) {
        return { ok: false, code: 'unknown_topic', message: 'There is no such project to follow.' };
      }
      for (const typing of this.runtime(projectId).typingNow()) sink.snapshot(topic, 0, typing);
    } else if (topic === 'health') {
      sink.snapshot('health', 0, this.health.snapshot());
    } else if (topic === 'engines') {
      sink.snapshot('engines', 0, this.engines.snapshot());
    } else if (topic === 'node' && person && client) {
      sink.snapshot('node', this.nodeStore.lastSeq(), this.nodeState(client));
      this.teamNodeSinks.set(sink, client);
    } else if (topic === 'node') {
      const missed = this.catchUp(this.nodeStore, afterSeq);
      if (missed) {
        for (const event of missed) if (!isPrivate(event)) sink.event('node', event);
      } else {
        sink.snapshot('node', this.nodeStore.lastSeq(), this.nodeState());
      }
    } else {
      const projectId = topic.slice('project:'.length);
      const project = getProject(this.nodeStore.db, projectId);
      if (!project || project.status !== 'ready' || hidden(projectId)) {
        return { ok: false, code: 'unknown_topic', message: 'There is no such project to follow.' };
      }
      const store = this.runtime(projectId).store;
      const missed = this.catchUp(store, afterSeq);
      if (missed) {
        for (const event of missed) sink.event(topic, event);
      } else {
        sink.snapshot(topic, store.lastSeq(), store.state);
      }
    }
    let set = this.sinks.get(topic);
    if (!set) {
      set = new Set();
      this.sinks.set(topic, set);
    }
    set.add(sink);
    return {
      ok: true,
      unsubscribe: () => {
        this.sinks.get(topic)?.delete(sink);
        if (topic === 'node') this.teamNodeSinks.delete(sink);
      },
    };
  }

  private catchUp<T extends NodeEventType | ProjectEventType, S>(store: EventStore<T, S>, afterSeq: number | undefined) {
    if (afterSeq === undefined) return null;
    const last = store.lastSeq();
    if (afterSeq > last || last - afterSeq > MAX_CATCH_UP) return null;
    return store.eventsAfter(afterSeq, MAX_CATCH_UP);
  }

  // ---- Lifecycle ------------------------------------------------------------------

  /** Resolves when every queued side effect that is due has been tried. */
  idle(): Promise<void> {
    return this.outbox.idle();
  }

  private readonly signInWatches = new Map<string, NodeJS.Timeout>();

  /** Looks at an engine's sign-in every few seconds for a while, so a finished sign-in shows by itself. */
  private watchSignIn(engineId: string): void {
    clearInterval(this.signInWatches.get(engineId));
    const before = JSON.stringify(this.engines.infoOf(engineId)?.signIn);
    const until = Date.now() + SIGN_IN_WATCH_MS;
    let looking = false;
    const timer = setInterval(() => {
      if (looking) return;
      if (Date.now() > until) return this.stopWatch(engineId);
      looking = true;
      void this.engines
        .checkSignIn(engineId)
        .then((signIn) => {
          if (JSON.stringify(signIn) !== before && signIn?.state === 'signed-in') this.stopWatch(engineId);
        })
        .catch(() => undefined)
        .finally(() => {
          looking = false;
        });
    }, SIGN_IN_STEP_MS);
    timer.unref();
    this.signInWatches.set(engineId, timer);
  }

  private stopWatch(engineId: string): void {
    clearInterval(this.signInWatches.get(engineId));
    this.signInWatches.delete(engineId);
  }

  async close(): Promise<void> {
    for (const id of [...this.signInWatches.keys()]) this.stopWatch(id);
    if (this.closed) return;
    this.closed = true;
    this.scheduler.stop();
    this.relay.close();
    await this.outbox.stop();
    await Promise.all([...this.runtimes.values()].map((runtime) => runtime.close()));
    this.nodeStore.close();
    this.sealed.close();
    // Last: waiting for browsers to exit must not give pending work a chance to run.
    await this.browsers.closeAll();
  }
}

function isPrivate(event: NodeEvent): boolean {
  return (PRIVATE_NODE_EVENTS as readonly string[]).includes(event.type);
}
