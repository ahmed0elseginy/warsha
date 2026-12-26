import { mkdirSync } from 'node:fs';
import { loadConfig } from './config.js';
import { NodeCore } from './core.js';
import type { EngineRegistry } from './engines/registry.js';
import { HealthRegistry } from './health.js';
import { ensureLocalIdentity } from './localClient.js';
import { acquireLock } from './lock.js';
import { createLocalProof } from './localProof.js';
import { ensureTls, lanAddresses, type NodeTls } from './network/tls.js';
import { errorMessage } from './health.js';
import { startApiServer, type ApiServer } from './server.js';

export interface RunningNode {
  core: NodeCore;
  port: number;
  stop(): Promise<void>;
}

export interface StartOptions {
  dataDir: string;
  /** Overrides the port in the settings file. 0 picks a free one. */
  port?: number;
  log?: (message: string) => void;
  /** The engines to offer. Tests pass their own. */
  engines?: EngineRegistry;
  /** The folder with the built web app. */
  webDir?: string;
  /** How long a minute of a turn's time limit lasts. Tests shorten it. */
  minuteMs?: number;
  /** Overrides the network port in the settings file. 0 picks a free one. */
  networkPort?: number;
  /** The addresses phones use. Tests pass their own; the node finds them otherwise. */
  addresses?: () => string[];
  sendPush?: import('./network/push.js').SendPush;
}

const ADDRESS_CHECK_MS = 30_000;

/**
 * Opens and closes the network port as the owner's setting says, and makes a new
 * certificate when the computer's address on the network changes.
 */
function watchNetwork(core: NodeCore, api: ApiServer, dataDir: string, port: number, addresses: () => string[], log: (m: string) => void): () => Promise<void> {
  let tls: NodeTls | null = null;
  let running: number | null = null;
  let problem: string | null = null;
  let chain = Promise.resolve();
  const queue = (work: () => Promise<void>): Promise<void> => (chain = chain.then(work, work));

  core.networkStatus = () => ({
    running: running !== null,
    port: running,
    addresses: tls?.addresses ?? [],
    caName: tls?.caName ?? null,
    caFingerprint: tls?.caFingerprint ?? null,
    problem,
  });

  const apply = (lan: boolean) =>
    queue(async () => {
      try {
        if (lan && running === null) {
          tls = await ensureTls(dataDir, addresses());
          running = await api.startLan(port, tls);
          core.ports.setTls(tls);
          problem = tls.addresses.length === 0 ? 'This computer has no address on a private network. Is it on Wi-Fi?' : null;
          log(`Phones on the same network can reach this node on port ${running}.`);
        } else if (!lan && running !== null) {
          await api.stopLan();
          core.ports.setTls(null);
          await core.ports.closeAll();
          running = null;
          problem = null;
          log('The node no longer listens on the network.');
        }
      } catch (error) {
        running = null;
        problem = `The network port could not be opened: ${errorMessage(error)}`;
        log(problem);
      }
    });

  const stopListening = core.onNetworkChange((lan) => void apply(lan));
  const timer = setInterval(() => {
    void queue(async () => {
      if (running === null || !tls) return;
      const now = addresses();
      if (now.join(',') === tls.addresses.join(',')) return;
      tls = await ensureTls(dataDir, now);
      api.setLanTls(tls);
      core.ports.setTls(tls);
      problem = now.length === 0 ? 'This computer has no address on a private network. Is it on Wi-Fi?' : null;
      log(`The network address changed to ${now.join(', ') || 'none'}; the certificate was renewed.`);
    }).catch(() => undefined);
  }, ADDRESS_CHECK_MS);
  timer.unref();
  void apply(core.lan);

  return async () => {
    clearInterval(timer);
    stopListening();
    await chain;
    await core.ports.closeAll();
  };
}

/** Starts the whole node: lock, settings, databases, local identity and the API. */
export async function startNode(options: StartOptions): Promise<RunningNode> {
  mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
  const release = acquireLock(options.dataDir);
  let core: NodeCore | null = null;
  try {
    const health = new HealthRegistry();
    const config = loadConfig(options.dataDir, health);
    core = new NodeCore({ dataDir: options.dataDir, health, engines: options.engines, log: options.log, minuteMs: options.minuteMs, sendPush: options.sendPush });
    await core.engines.detect();
    await ensureLocalIdentity(core);
    const localProof = createLocalProof(options.dataDir);
    const api = await startApiServer({ core, port: options.port ?? config.port, log: options.log, webDir: options.webDir, localProof });
    const running = core;
    running.ownPorts = () => [api.port, ...(running.networkStatus().port !== null ? [running.networkStatus().port!] : [])];
    running.apiPort = () => api.port;
    running.applyRelay();
    const stopNetwork = watchNetwork(core, api, options.dataDir, options.networkPort ?? config.networkPort, options.addresses ?? lanAddresses, options.log ?? (() => undefined));
    let stopped = false;
    return {
      core: running,
      port: api.port,
      async stop() {
        if (stopped) return;
        stopped = true;
        try {
          await stopNetwork();
          running.relay.close();
          await api.close();
          await running.close();
        } finally {
          release();
        }
      },
    };
  } catch (error) {
    try {
      if (core) await core.close();
    } finally {
      release();
    }
    throw error;
  }
}
