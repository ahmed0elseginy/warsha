import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { errorMessage, type HealthRegistry } from './health.js';
import { files } from './paths.js';

export const DEFAULT_PORT = 4517;
/** Where phones on the same network reach the node, once the owner allows it. */
export const DEFAULT_NETWORK_PORT = 4518;

/** The current shape. Secrets never go in this file (plan 3.2). */
export const Config = z.object({
  version: z.literal(2),
  port: z.number().int().min(1).max(65535),
  networkPort: z.number().int().min(1).max(65535),
});
export type Config = z.infer<typeof Config>;

export const DEFAULT_CONFIG: Config = { version: 2, port: DEFAULT_PORT, networkPort: DEFAULT_NETWORK_PORT };

/** `migrations[n]` turns a version n+1 file into version n+2. Shipped entries are never edited. */
export type Migration = (old: Record<string, unknown>) => Record<string, unknown>;
const MIGRATIONS: readonly Migration[] = [
  // Version 2 (stage 8): the network port.
  (old) => ({ ...old, networkPort: DEFAULT_NETWORK_PORT }),
];

export interface VersionedFile<T> {
  file: string;
  schema: z.ZodType<T>;
  /** The version `schema` describes: `migrations.length + 1`. */
  version: number;
  migrations: readonly Migration[];
  defaults: T;
}

export interface LoadResult<T> {
  value: T;
  /** Set when the file on disk could not be used and defaults were taken instead. */
  problem: string | null;
}

function writeAtomic(file: string, value: unknown): void {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temp, file);
}

/**
 * Reads a versioned JSON file, migrating it forward one version at a time. A damaged file
 * is set aside under a new name, never overwritten. A file from a newer build stops the
 * start, because guessing at its meaning could lose settings.
 */
export function loadVersioned<T>(spec: VersionedFile<T>): LoadResult<T> {
  if (!existsSync(spec.file)) {
    writeAtomic(spec.file, spec.defaults);
    return { value: spec.defaults, problem: null };
  }
  let data: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(readFileSync(spec.file, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object');
    data = parsed as Record<string, unknown>;
    const version = data.version;
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
      throw new Error('no valid "version" field');
    }
    if (version > spec.version) {
      throw new NewerVersionError(
        `${spec.file} is version ${version}, but this build only knows version ${spec.version}. ` +
          'It was written by a newer Warsha.',
      );
    }
    const migrated = version < spec.version;
    for (let v = version; v < spec.version; v += 1) {
      const migrate = spec.migrations[v - 1];
      if (!migrate) throw new Error(`no migration from version ${v}`);
      data = { ...migrate(data), version: v + 1 };
    }
    const value = spec.schema.parse(data);
    if (migrated) writeAtomic(spec.file, value);
    return { value, problem: null };
  } catch (error) {
    if (error instanceof NewerVersionError) throw error;
    const aside = `${spec.file}.damaged-${Date.now()}`;
    renameSync(spec.file, aside);
    writeAtomic(spec.file, spec.defaults);
    return {
      value: spec.defaults,
      problem: `The settings file could not be read (${errorMessage(error)}). It was kept as ${aside} and defaults are in use.`,
    };
  }
}

export class NewerVersionError extends Error {}

/** Changes the port the node listens on next time it starts. Used by the desktop app while the node is stopped. */
export function setConfigPort(dataDir: string, port: number): Config {
  const current = loadVersioned({ file: files.config(dataDir), schema: Config, version: MIGRATIONS.length + 1, migrations: MIGRATIONS, defaults: DEFAULT_CONFIG });
  const next = Config.parse({ ...current.value, port });
  writeAtomic(files.config(dataDir), next);
  return next;
}

export function loadConfig(dataDir: string, health: HealthRegistry): Config {
  const result = loadVersioned({
    file: files.config(dataDir),
    schema: Config,
    version: MIGRATIONS.length + 1,
    migrations: MIGRATIONS,
    defaults: DEFAULT_CONFIG,
  });
  health.report('config', result.problem === null ? { state: 'ok' } : { state: 'degraded', reason: result.problem });
  return result.value;
}
