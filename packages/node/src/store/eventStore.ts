import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import {
  eventPayloads,
  Receipt,
  type Actor,
  type EventEnvelope,
  type EventOf,
  type EventPayload,
  type EventType,
} from '@warsha/contracts';

export type Db = Database.Database;

/**
 * Tables every store has (plan 3.2). Events are the record; receipts make a repeated
 * command safe; the outbox holds side effects until after the commit.
 */
const BASE_SCHEMA = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

CREATE TABLE events (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  id         TEXT NOT NULL UNIQUE,
  project_id TEXT,
  owner_id   TEXT NOT NULL,
  type       TEXT NOT NULL,
  payload    TEXT NOT NULL,
  actor_kind TEXT NOT NULL,
  actor_id   TEXT NOT NULL,
  command_id TEXT,
  at         TEXT NOT NULL
) STRICT;

CREATE TABLE receipts (
  command_id   TEXT PRIMARY KEY,
  project_id   TEXT,
  owner_id     TEXT NOT NULL,
  client_id    TEXT NOT NULL,
  type         TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  receipt      TEXT NOT NULL,
  at           TEXT NOT NULL
) STRICT;

CREATE TABLE outbox (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id      TEXT,
  owner_id        TEXT NOT NULL,
  kind            TEXT NOT NULL,
  payload         TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending',
  attempts        INTEGER NOT NULL DEFAULT 0,
  last_error      TEXT,
  created_at      TEXT NOT NULL,
  next_attempt_at TEXT NOT NULL,
  done_at         TEXT
) STRICT;
CREATE INDEX outbox_pending ON outbox (status, next_attempt_at);
`;

/** A read model kept in memory and folded from the log, instead of in tables. */
export interface StateSpec<T extends EventType, S> {
  initial: () => S;
  apply: (state: S, event: EventOf<T>) => S;
  /** Event types the fold never looks at. Skipped when loading, to keep startup fast. */
  ignores: readonly T[];
}

export interface StoreSpec<T extends EventType, S = null> {
  /** Applied once each, in order, after the base schema. Never edit one that has shipped. */
  migrations: readonly string[];
  /** Tables that are derived from events and may be emptied and rebuilt. */
  projectionTables: readonly string[];
  /** One function per event type. A missing one is a type error. */
  projectors: { [K in T]: (db: Db, event: EventEnvelope<K>) => void };
  state?: StateSpec<T, S>;
}

export interface StoreOptions {
  /** Null for the node's own store. Stamped on every row. */
  projectId: string | null;
  /** Given for project stores. The node store creates it on first open. */
  ownerId?: string;
  now?: () => Date;
}

export interface StoredReceipt {
  clientId: string;
  payloadHash: string;
  receipt: Receipt;
}

export interface PendingEffect {
  id: number;
  kind: string;
  payload: unknown;
  attempts: number;
}

interface EventRow {
  seq: number;
  id: string;
  project_id: string | null;
  owner_id: string;
  type: string;
  payload: string;
  actor_kind: string;
  actor_id: string;
  command_id: string | null;
  at: string;
}

export interface AppendOptions {
  actor: Actor;
  commandId?: string | null;
  /** A fixed id makes an append safe to repeat: see `Tx.hasEvent`. */
  id?: string;
}

/** The write side of one transaction. Only valid inside `EventStore.transact`. */
export class Tx<T extends EventType, S = null> {
  readonly events: EventOf<T>[] = [];
  effectsQueued = 0;
  /** The read model as this transaction has changed it so far. */
  state: S;

  constructor(private readonly store: EventStore<T, S>) {
    this.state = store.state;
  }

  get db(): Db {
    return this.store.db;
  }

  get now(): string {
    return this.store.nowIso();
  }

  append<K extends T>(type: K, payload: EventPayload<K>, options: AppendOptions): EventEnvelope<K> {
    const checked = eventPayloads[type].parse(payload) as EventPayload<K>;
    const at = this.now;
    const id = options.id ?? randomUUID();
    const commandId = options.commandId ?? null;
    const info = this.store
      .prepared(
        `INSERT INTO events (id, project_id, owner_id, type, payload, actor_kind, actor_id, command_id, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        this.store.projectId,
        this.store.ownerId,
        type,
        JSON.stringify(checked),
        options.actor.kind,
        options.actor.id,
        commandId,
        at,
      );
    const event: EventEnvelope<K> = {
      seq: Number(info.lastInsertRowid),
      id,
      projectId: this.store.projectId,
      ownerId: this.store.ownerId,
      type,
      payload: checked,
      actor: options.actor,
      commandId,
      at,
    };
    this.store.project(event);
    this.state = this.store.fold(this.state, event);
    this.events.push(event);
    return event;
  }

  hasEvent(id: string): boolean {
    return this.db.prepare('SELECT 1 FROM events WHERE id = ?').get(id) !== undefined;
  }

  /** Queues a side effect. It runs after this transaction commits, never before. */
  enqueue(kind: string, payload: unknown): void {
    const at = this.now;
    this.db
      .prepare(
        `INSERT INTO outbox (project_id, owner_id, kind, payload, created_at, next_attempt_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(this.store.projectId, this.store.ownerId, kind, JSON.stringify(payload), at, at);
    this.effectsQueued += 1;
  }

  completeEffect(id: number): void {
    this.db
      .prepare(`UPDATE outbox SET status = 'done', done_at = ?, last_error = NULL WHERE id = ?`)
      .run(this.now, id);
  }

  getReceipt(commandId: string): StoredReceipt | null {
    const row = this.db
      .prepare('SELECT client_id, payload_hash, receipt FROM receipts WHERE command_id = ?')
      .get(commandId) as { client_id: string; payload_hash: string; receipt: string } | undefined;
    if (!row) return null;
    return {
      clientId: row.client_id,
      payloadHash: row.payload_hash,
      receipt: Receipt.parse(JSON.parse(row.receipt)),
    };
  }

  saveReceipt(type: string, stored: StoredReceipt): void {
    this.db
      .prepare(
        `INSERT INTO receipts (command_id, project_id, owner_id, client_id, type, payload_hash, receipt, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        stored.receipt.commandId,
        this.store.projectId,
        this.store.ownerId,
        stored.clientId,
        type,
        stored.payloadHash,
        JSON.stringify(stored.receipt),
        this.now,
      );
  }

  /**
   * Runs `fn` so that, if it throws, everything it wrote is undone while the surrounding
   * transaction stays usable. This is how a rejected command still leaves a receipt.
   */
  attempt<R>(fn: () => R): R {
    const eventsBefore = this.events.length;
    const effectsBefore = this.effectsQueued;
    const stateBefore = this.state;
    try {
      return this.db.transaction(fn)();
    } catch (error) {
      this.events.length = eventsBefore;
      this.effectsQueued = effectsBefore;
      this.state = stateBefore;
      throw error;
    }
  }
}

export class EventStore<T extends EventType, S = null> {
  readonly db: Db;
  /** The in-memory read model, when the store has one. Replaced only after a commit. */
  state: S;
  readonly projectId: string | null;
  readonly ownerId: string;
  private readonly now: () => Date;
  private readonly commitListeners = new Set<(events: EventOf<T>[]) => void>();
  private readonly effectListeners = new Set<() => void>();
  private readonly statements = new Map<string, Database.Statement>();

  constructor(
    file: string,
    private readonly spec: StoreSpec<T, S>,
    options: StoreOptions,
  ) {
    this.now = options.now ?? (() => new Date());
    this.projectId = options.projectId;
    this.db = new Database(file);
    try {
      this.db.pragma('journal_mode = WAL');
      this.db.pragma('synchronous = FULL');
      this.db.pragma('foreign_keys = ON');
      this.db.pragma('busy_timeout = 5000');
      this.migrate();
      this.ownerId = this.resolveOwner(options.ownerId);
      this.state = this.loadState();
    } catch (error) {
      // A database this build cannot use is let go, so the file is not held open (on Windows,
      // locked) by a store nobody has.
      this.db.close();
      throw error;
    }
  }

  fold(state: S, event: EventOf<T>): S {
    return this.spec.state ? this.spec.state.apply(state, event) : state;
  }

  private loadState(): S {
    const spec = this.spec.state;
    if (!spec) return null as S;
    let state = spec.initial();
    const ignored = spec.ignores.map(() => '?').join(', ');
    const query = this.db.prepare(
      `SELECT * FROM events WHERE seq > ? ${ignored ? `AND type NOT IN (${ignored})` : ''} ORDER BY seq LIMIT 2000`,
    );
    let after = 0;
    for (;;) {
      const rows = query.all(after, ...spec.ignores) as EventRow[];
      for (const row of rows) state = spec.apply(state, this.fromRow(row));
      const last = rows.at(-1);
      if (!last) return state;
      after = last.seq;
    }
  }

  nowIso(): string {
    return this.now().toISOString();
  }

  private migrate(): void {
    const all = [BASE_SCHEMA, ...this.spec.migrations];
    const current = this.db.pragma('user_version', { simple: true }) as number;
    if (current > all.length) {
      throw new Error(
        `This database is at schema version ${current}, but this build only knows version ${all.length}. ` +
          'It was written by a newer Warsha.',
      );
    }
    for (let version = current; version < all.length; version += 1) {
      const sql = all[version];
      if (sql === undefined) throw new Error(`Missing migration ${version + 1}`);
      this.db.transaction(() => {
        this.db.exec(sql);
        this.db.pragma(`user_version = ${version + 1}`);
      })();
    }
  }

  private resolveOwner(given: string | undefined): string {
    const stored = this.getMeta('owner_id');
    if (stored !== null) {
      if (given !== undefined && given !== stored) {
        throw new Error('This database belongs to a different owner.');
      }
      return stored;
    }
    const ownerId = given ?? randomUUID();
    this.setMeta('owner_id', ownerId);
    return ownerId;
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  /** Called by `Tx.append`. Not for use elsewhere. */
  project(event: EventOf<T>): void {
    const projector = this.spec.projectors[event.type];
    projector(this.db, event);
  }

  /**
   * One transaction for events, read models, the receipt and queued effects: all of it
   * happens or none of it does. Listeners hear about it only after the commit.
   */
  transact<R>(fn: (tx: Tx<T, S>) => R): R {
    const tx = new Tx<T, S>(this);
    const result = this.db.transaction(() => fn(tx)).immediate();
    this.state = tx.state;
    if (tx.events.length > 0) {
      for (const listener of this.commitListeners) listener(tx.events);
    }
    if (tx.effectsQueued > 0) {
      for (const listener of this.effectListeners) listener();
    }
    return result;
  }

  onCommit(listener: (events: EventOf<T>[]) => void): () => void {
    this.commitListeners.add(listener);
    return () => this.commitListeners.delete(listener);
  }

  onEffectsQueued(listener: () => void): () => void {
    this.effectListeners.add(listener);
    return () => this.effectListeners.delete(listener);
  }

  lastSeq(): number {
    const row = this.db.prepare('SELECT MAX(seq) AS seq FROM events').get() as { seq: number | null };
    return row.seq ?? 0;
  }

  /** A statement compiled once and kept: the ones run for every line an agent says. */
  prepared(sql: string): Database.Statement {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  /** Events of one type whose payload field `field` equals `value`, newest last. */
  eventsWhere<K extends T>(type: K, field: string, value: string, limit: number): EventEnvelope<K>[] {
    // The type and the field are written into the statement, not bound: SQLite uses an index on
    // an expression only when the query spells that expression the same way. Both come from code.
    if (!/^[a-z_.]+$/.test(type) || !/^[A-Za-z]+$/.test(field)) throw new Error(`Not a type or field to search by: ${type}, ${field}`);
    const rows = this.prepared(
      `SELECT * FROM (
         SELECT * FROM events WHERE type = '${type}' AND json_extract(payload, '$.${field}') = ? ORDER BY seq DESC LIMIT ?
       ) ORDER BY seq`,
    ).all(value, limit) as EventRow[];
    return rows.map((row) => this.fromRow(row) as unknown as EventEnvelope<K>);
  }

  eventsAfter(seq: number, limit = 1000): EventOf<T>[] {
    const rows = this.db
      .prepare('SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?')
      .all(seq, limit) as EventRow[];
    return rows.map((row) => this.fromRow(row));
  }

  private fromRow(row: EventRow): EventOf<T> {
    if (!Object.hasOwn(this.spec.projectors, row.type)) {
      throw new Error(`Event ${row.seq} has type "${row.type}", which this build does not know.`);
    }
    const type = row.type as T;
    return {
      seq: row.seq,
      id: row.id,
      projectId: row.project_id,
      ownerId: row.owner_id,
      type,
      payload: eventPayloads[type].parse(JSON.parse(row.payload)),
      actor: { kind: row.actor_kind, id: row.actor_id },
      commandId: row.command_id,
      at: row.at,
    } as EventOf<T>;
  }

  /** Empties every read model and replays the whole log into them. */
  rebuildProjections(): void {
    this.db
      .transaction(() => {
        for (const table of this.spec.projectionTables) this.db.exec(`DELETE FROM "${table}"`);
        // Read in pages: SQLite cannot write to a connection while a query on it is open.
        let after = 0;
        for (;;) {
          const page = this.eventsAfter(after);
          for (const event of page) this.project(event);
          const last = page.at(-1);
          if (!last) break;
          after = last.seq;
        }
      })
      .immediate();
  }

  pendingEffects(): PendingEffect[] {
    const rows = this.db
      .prepare(
        `SELECT id, kind, payload, attempts FROM outbox
         WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY id`,
      )
      .all(this.nowIso()) as { id: number; kind: string; payload: string; attempts: number }[];
    return rows.map((row) => ({ ...row, payload: JSON.parse(row.payload) as unknown }));
  }

  /** When the next waiting effect is due, or null when none is waiting. */
  nextEffectTime(): string | null {
    const row = this.db
      .prepare(`SELECT MIN(next_attempt_at) AS at FROM outbox WHERE status = 'pending'`)
      .get() as { at: string | null };
    return row.at;
  }

  /** The oldest effect that has failed and is waiting for another try, if any. */
  failingEffect(): { kind: string; error: string } | null {
    const row = this.db
      .prepare(`SELECT kind, last_error FROM outbox WHERE status = 'pending' AND attempts > 0 ORDER BY id LIMIT 1`)
      .get() as { kind: string; last_error: string | null } | undefined;
    return row ? { kind: row.kind, error: row.last_error ?? 'unknown error' } : null;
  }

  failEffect(id: number, error: string, nextAttemptAt: string): void {
    this.db
      .prepare('UPDATE outbox SET attempts = attempts + 1, last_error = ?, next_attempt_at = ? WHERE id = ?')
      .run(error, nextAttemptAt, id);
  }

  close(): void {
    this.db.close();
  }
}
