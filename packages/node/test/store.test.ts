import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import type { AuthedClient } from '../src/core.js';
import { NodeCore } from '../src/core.js';
import { HealthRegistry } from '../src/health.js';
import { OutboxRunner } from '../src/outbox.js';
import { files } from '../src/paths.js';
import { openNodeStore } from '../src/store/nodeStore.js';
import { fakeClock, MINUTE, onCleanup, tempDir } from './helpers.js';

const operator: AuthedClient = { id: 'client-op', scope: 'operate' };
const node = { kind: 'node', id: 'node' } as const;

function openCore(dataDir: string, now?: () => Date): NodeCore {
  const core = new NodeCore({ dataDir, now });
  onCleanup(() => core.close());
  return core;
}

/** Reads a database file directly, the way a restart would find it. */
function inspect<T>(file: string, read: (db: Database.Database) => T): T {
  const db = new Database(file, { readonly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

function eventTypes(file: string): string[] {
  return inspect(file, (db) =>
    (db.prepare('SELECT type FROM events ORDER BY seq').all() as { type: string }[]).map((r) => r.type),
  );
}

describe('commands and receipts', () => {
  it('runs a repeated command once and returns the stored receipt', async () => {
    const dataDir = tempDir();
    const core = openCore(dataDir);
    const command = { type: 'project.create', payload: { name: 'Shop', path: dataDir } } as const;

    const first = core.execute(operator, 'cmd-1', command);
    const second = core.execute(operator, 'cmd-1', command);
    await core.idle();

    expect(first.status).toBe('accepted');
    expect(second).toEqual(first);
    expect(core.nodeState().projects).toHaveLength(1);
    expect(eventTypes(files.nodeDb(dataDir)).filter((t) => t === 'project.registered')).toHaveLength(1);
  });

  it('refuses a command id that was used for something else', () => {
    const dataDir = tempDir();
    const core = openCore(dataDir);
    core.execute(operator, 'cmd-1', { type: 'pairing.createCode', payload: { scope: 'view' } });

    const other = core.execute(operator, 'cmd-1', { type: 'pairing.createCode', payload: { scope: 'operate' } });
    const otherClient = core.execute({ id: 'someone-else', scope: 'operate' }, 'cmd-1', {
      type: 'pairing.createCode',
      payload: { scope: 'view' },
    });

    expect(other).toMatchObject({ status: 'rejected', error: { code: 'command_id_reused' } });
    expect(otherClient).toMatchObject({ status: 'rejected', error: { code: 'command_id_reused' } });
  });

  it('stores a rejection, so a retry gets the same answer and writes nothing', () => {
    const dataDir = tempDir();
    const core = openCore(dataDir);
    const command = { type: 'project.create', payload: { name: 'Shop', path: 'relative/path' } } as const;

    const first = core.execute(operator, 'cmd-1', command);
    const second = core.execute(operator, 'cmd-1', command);

    expect(first).toMatchObject({ status: 'rejected', error: { code: 'invalid_path' } });
    expect(second).toEqual(first);
    expect(eventTypes(files.nodeDb(dataDir))).toEqual([]);
  });

  it('enforces the scope a command needs', () => {
    const core = openCore(tempDir());
    for (const scope of ['view', 'answer'] as const) {
      const receipt = core.execute({ id: `client-${scope}`, scope }, `cmd-${scope}`, {
        type: 'pairing.createCode',
        payload: { scope: 'operate' },
      });
      expect(receipt).toMatchObject({ status: 'rejected', error: { code: 'forbidden' } });
    }
  });

  it('undoes everything a failed attempt wrote, and keeps the transaction usable', () => {
    const store = openNodeStore(files.nodeDb(tempDir()), {});
    onCleanup(() => store.close());

    store.transact((tx) => {
      expect(() =>
        tx.attempt(() => {
          tx.append('project.registered', { projectId: 'p1', name: 'Shop', path: '/x' }, { actor: node });
          tx.enqueue('project.init', { projectId: 'p1' });
          throw new Error('handler failed');
        }),
      ).toThrow('handler failed');
      expect(tx.events).toHaveLength(0);
      tx.append('project.registered', { projectId: 'p2', name: 'Other', path: '/y' }, { actor: node });
    });

    expect(store.eventsAfter(0).map((e) => e.payload)).toEqual([{ projectId: 'p2', name: 'Other', path: '/y' }]);
    expect(store.pendingEffects()).toEqual([]);
  });
});

describe('replay', () => {
  it('rebuilds every read model from the event log alone', async () => {
    const dataDir = tempDir();
    const clock = fakeClock();
    const core = openCore(dataDir, clock.now);

    const created = core.execute(operator, 'c1', { type: 'project.create', payload: { name: 'Shop', path: dataDir } });
    await core.idle();
    const projectId = (created as { result: { projectId: string } }).result.projectId;
    clock.advance(MINUTE);
    core.execute(operator, 'c2', { type: 'project.rename', payload: { projectId, name: 'Shop 2' } });
    const code = core.execute(operator, 'c3', { type: 'pairing.createCode', payload: { scope: 'view' } });
    core.pair('WRONG-CODE', 'A'.repeat(43), 'Phone');
    const paired = core.pair((code as { result: { code: string } }).result.code, 'A'.repeat(43), 'Phone');
    expect(paired.ok).toBe(true);
    clock.advance(MINUTE);
    core.execute(operator, 'c4', {
      type: 'client.revoke',
      payload: { clientId: paired.ok ? paired.client.id : '' },
    });
    core.execute(operator, 'c5', { type: 'project.archive', payload: { projectId } });
    await core.close();

    const tables = ['projects', 'clients', 'pairing_codes'];
    const dump = () =>
      inspect(files.nodeDb(dataDir), (db) =>
        tables.map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()),
      );
    const before = dump();
    expect(before[0]).toHaveLength(1);
    expect(before[1]).toHaveLength(1);

    // A later clock proves projections take time from the events, not from "now".
    clock.advance(DAY_LATER);
    const store = openNodeStore(files.nodeDb(dataDir), { now: clock.now });
    store.rebuildProjections();
    store.close();

    expect(dump()).toEqual(before);
  });
});

const DAY_LATER = 24 * 60 * MINUTE;

describe('side effects', () => {
  it('finishes an effect that was committed just before a crash', async () => {
    const dataDir = tempDir();
    const crashed = new NodeCore({ dataDir });
    const receipt = crashed.execute(operator, 'c1', {
      type: 'project.create',
      payload: { name: 'Shop', path: dataDir },
    });
    // Closing in the same tick stops the node after the commit and before the effect ran.
    await crashed.close();
    const projectId = (receipt as { result: { projectId: string } }).result.projectId;
    expect(inspect(files.nodeDb(dataDir), (db) => db.prepare('SELECT status FROM outbox').all())).toEqual([
      { status: 'pending' },
    ]);
    expect(inspect(files.nodeDb(dataDir), (db) => db.prepare('SELECT status FROM projects').all())).toEqual([
      { status: 'initializing' },
    ]);

    const restarted = openCore(dataDir);
    await restarted.idle();

    expect(restarted.nodeState().projects).toMatchObject([{ id: projectId, status: 'ready' }]);
    expect(eventTypes(files.projectDb(dataDir, projectId))).toEqual(['project.created']);
    await restarted.close();
    expect(inspect(files.nodeDb(dataDir), (db) => db.prepare('SELECT status FROM outbox').all())).toEqual([
      { status: 'done' },
    ]);
  });

  it('can repeat an effect that ran but was never marked done', async () => {
    const dataDir = tempDir();
    const first = new NodeCore({ dataDir });
    const receipt = first.execute(operator, 'c1', { type: 'project.create', payload: { name: 'Shop', path: dataDir } });
    await first.idle();
    await first.close();
    const projectId = (receipt as { result: { projectId: string } }).result.projectId;

    // The crash this stands for: the project database was written, the outbox row was not.
    const raw = new Database(files.nodeDb(dataDir));
    raw.prepare(`UPDATE outbox SET status = 'pending', done_at = NULL`).run();
    raw.close();

    const restarted = openCore(dataDir);
    await restarted.idle();

    expect(eventTypes(files.projectDb(dataDir, projectId))).toEqual(['project.created']);
    expect(restarted.nodeState().projects).toMatchObject([{ status: 'ready' }]);
  });

  it('reports a failing effect in health, retries it later, and recovers', async () => {
    const clock = fakeClock();
    const health = new HealthRegistry(clock.now);
    const store = openNodeStore(files.nodeDb(tempDir()), { now: clock.now });
    const outbox = new OutboxRunner(store, health, 'outbox');
    onCleanup(async () => {
      await outbox.stop();
      store.close();
    });
    let calls = 0;
    outbox.register('flaky', () => {
      calls += 1;
      if (calls === 1) throw new Error('disk is full');
    });

    store.transact((tx) => tx.enqueue('flaky', {}));
    await outbox.idle();
    expect(calls).toBe(1);
    expect(health.snapshot().services).toMatchObject([{ service: 'outbox', state: 'degraded' }]);
    expect(health.snapshot().services[0]?.reason).toContain('disk is full');

    // Not due yet: nothing runs, and the failure stays visible.
    await outbox.idle();
    expect(calls).toBe(1);
    expect(health.snapshot().services).toMatchObject([{ state: 'degraded' }]);

    clock.advance(MINUTE);
    await outbox.idle();
    expect(calls).toBe(2);
    expect(health.snapshot().services).toMatchObject([{ service: 'outbox', state: 'ok', reason: null }]);
  });
});

describe('schema', () => {
  it('refuses a database written by a newer build', () => {
    const file = files.nodeDb(tempDir());
    openNodeStore(file, {}).close();
    const raw = new Database(file);
    raw.pragma('user_version = 99');
    raw.close();

    expect(() => openNodeStore(file, {})).toThrow(/newer Warsha/);
  });
});
