import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DEFAULT_CONFIG, loadConfig, loadVersioned, NewerVersionError, type Migration } from '../src/config.js';
import { HealthRegistry } from '../src/health.js';
import { files } from '../src/paths.js';
import { tempDir } from './helpers.js';

describe('settings file', () => {
  it('is created with defaults on first start', () => {
    const dir = tempDir();
    const health = new HealthRegistry();

    expect(loadConfig(dir, health)).toEqual(DEFAULT_CONFIG);
    expect(JSON.parse(readFileSync(files.config(dir), 'utf8'))).toEqual(DEFAULT_CONFIG);
    expect(health.snapshot().services).toMatchObject([{ service: 'config', state: 'ok' }]);
  });

  it('keeps a damaged file aside, uses defaults, and says so in health', () => {
    const dir = tempDir();
    writeFileSync(files.config(dir), '{ "version": 1, "port": ');
    const health = new HealthRegistry();

    expect(loadConfig(dir, health)).toEqual(DEFAULT_CONFIG);
    const aside = readdirSync(dir).filter((name) => name.startsWith('config.json.damaged-'));
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(dir, aside[0] ?? ''), 'utf8')).toBe('{ "version": 1, "port": ');
    expect(health.snapshot().services).toMatchObject([{ service: 'config', state: 'degraded' }]);
  });

  it('treats a value outside the schema as damage, not as a setting', () => {
    const dir = tempDir();
    writeFileSync(files.config(dir), JSON.stringify({ version: 1, port: 'eighty' }));
    const health = new HealthRegistry();

    expect(loadConfig(dir, health).port).toBe(DEFAULT_CONFIG.port);
    expect(health.snapshot().services[0]?.state).toBe('degraded');
  });

  it('moves a version 1 file forward, adding the network port', () => {
    const dir = tempDir();
    writeFileSync(files.config(dir), JSON.stringify({ version: 1, port: 5000 }));
    expect(loadConfig(dir, new HealthRegistry())).toEqual({ version: 2, port: 5000, networkPort: 4518 });
    expect(JSON.parse(readFileSync(files.config(dir), 'utf8'))).toEqual({ version: 2, port: 5000, networkPort: 4518 });
  });

  it('stops instead of guessing at a file from a newer build', () => {
    const dir = tempDir();
    const original = JSON.stringify({ version: 3, port: 5000, somethingNew: true });
    writeFileSync(files.config(dir), original);

    expect(() => loadConfig(dir, new HealthRegistry())).toThrow(NewerVersionError);
    expect(readFileSync(files.config(dir), 'utf8')).toBe(original);
  });

  it('migrates an old file one version at a time and saves the result', () => {
    const file = join(tempDir(), 'settings.json');
    writeFileSync(file, JSON.stringify({ version: 1, listen: 4000 }));
    const migrations: Migration[] = [
      (old) => ({ port: old.listen }),
      (old) => ({ ...old, network: false }),
    ];
    const schema = z.object({ version: z.literal(3), port: z.number(), network: z.boolean() });
    const spec = { file, schema, version: 3, migrations, defaults: { version: 3, port: 1, network: false } as const };

    const result = loadVersioned(spec);

    expect(result).toEqual({ value: { version: 3, port: 4000, network: false }, problem: null });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 3, port: 4000, network: false });
    expect(existsSync(`${file}.tmp`)).toBe(false);
  });
});
