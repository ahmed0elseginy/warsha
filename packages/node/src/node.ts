import { mkdirSync } from 'node:fs';
import { loadConfig } from './config.js';
import { NodeCore } from './core.js';
import type { EngineRegistry } from './engines/registry.js';
import { HealthRegistry } from './health.js';
import { ensureLocalIdentity } from './localClient.js';
import { acquireLock } from './lock.js';
import { startApiServer } from './server.js';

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
}

/** Starts the whole node: lock, settings, databases, local identity and the API. */
export async function startNode(options: StartOptions): Promise<RunningNode> {
  mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
  const release = acquireLock(options.dataDir);
  let core: NodeCore | null = null;
  try {
    const health = new HealthRegistry();
    const config = loadConfig(options.dataDir, health);
    core = new NodeCore({ dataDir: options.dataDir, health, engines: options.engines, log: options.log, minuteMs: options.minuteMs });
    await core.engines.detect();
    await ensureLocalIdentity(core);
    const api = await startApiServer({ core, port: options.port ?? config.port, log: options.log, webDir: options.webDir });
    const running = core;
    let stopped = false;
    return {
      core: running,
      port: api.port,
      async stop() {
        if (stopped) return;
        stopped = true;
        try {
          await api.close();
          await running.close();
        } finally {
          release();
        }
      },
    };
  } catch (error) {
    if (core) await core.close();
    release();
    throw error;
  }
}
