import type {
  ClientKind,
  ClientScope,
  ClientSummary,
  NodeEventType,
  ProjectStatus,
  ProjectSummary,
} from '@warsha/contracts';
import { EventStore, type Db, type StoreOptions, type StoreSpec } from './eventStore.js';

/** How many wrong codes void every pairing code that was open at the time. */
export const MAX_PAIRING_FAILURES = 5;

const spec: StoreSpec<NodeEventType> = {
  migrations: [
    `
    CREATE TABLE projects (
      id          TEXT PRIMARY KEY,
      owner_id    TEXT NOT NULL,
      name        TEXT NOT NULL,
      path        TEXT NOT NULL,
      status      TEXT NOT NULL,
      created_at  TEXT NOT NULL,
      archived_at TEXT
    ) STRICT;

    CREATE TABLE clients (
      id           TEXT PRIMARY KEY,
      owner_id     TEXT NOT NULL,
      name         TEXT NOT NULL,
      public_key   TEXT NOT NULL,
      scope        TEXT NOT NULL,
      kind         TEXT NOT NULL,
      paired_at    TEXT NOT NULL,
      last_seen_at TEXT,
      revoked_at   TEXT
    ) STRICT;

    CREATE TABLE pairing_codes (
      id              TEXT PRIMARY KEY,
      owner_id        TEXT NOT NULL,
      code_hash       TEXT NOT NULL,
      scope           TEXT NOT NULL,
      created_at      TEXT NOT NULL,
      expires_at      TEXT NOT NULL,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      used_at         TEXT
    ) STRICT;
    CREATE INDEX pairing_codes_hash ON pairing_codes (code_hash);
    `,
  ],
  projectionTables: ['projects', 'clients', 'pairing_codes'],
  // Projectors read time from the event, never from the clock, so a replay gives the same rows.
  projectors: {
    'project.registered': (db, e) => {
      db.prepare(
        `INSERT INTO projects (id, owner_id, name, path, status, created_at) VALUES (?, ?, ?, ?, 'initializing', ?)`,
      ).run(e.payload.projectId, e.ownerId, e.payload.name, e.payload.path, e.at);
    },
    'project.ready': (db, e) => {
      db.prepare(`UPDATE projects SET status = 'ready' WHERE id = ? AND status = 'initializing'`).run(
        e.payload.projectId,
      );
    },
    'project.renamed': (db, e) => {
      db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(e.payload.name, e.payload.projectId);
    },
    'project.archived': (db, e) => {
      db.prepare(`UPDATE projects SET status = 'archived', archived_at = ? WHERE id = ?`).run(
        e.at,
        e.payload.projectId,
      );
    },
    'pairing.code_created': (db, e) => {
      db.prepare(
        'INSERT INTO pairing_codes (id, owner_id, code_hash, scope, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(e.payload.codeId, e.ownerId, e.payload.codeHash, e.payload.scope, e.at, e.payload.expiresAt);
    },
    'pairing.failed': (db, e) => {
      db.prepare(
        'UPDATE pairing_codes SET failed_attempts = failed_attempts + 1 WHERE used_at IS NULL AND expires_at > ?',
      ).run(e.at);
    },
    'client.paired': (db, e) => {
      const p = e.payload;
      db.prepare(
        'INSERT INTO clients (id, owner_id, name, public_key, scope, kind, paired_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(p.clientId, e.ownerId, p.name, p.publicKey, p.scope, p.kind, e.at);
      if (p.codeId !== null) {
        db.prepare('UPDATE pairing_codes SET used_at = ? WHERE id = ?').run(e.at, p.codeId);
      }
    },
    'client.connected': (db, e) => {
      db.prepare('UPDATE clients SET last_seen_at = ? WHERE id = ?').run(e.at, e.payload.clientId);
    },
    'client.revoked': (db, e) => {
      db.prepare('UPDATE clients SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(
        e.at,
        e.payload.clientId,
      );
    },
  },
};

export type NodeStore = EventStore<NodeEventType>;

export function openNodeStore(file: string, options: Omit<StoreOptions, 'projectId'>): NodeStore {
  return new EventStore(file, spec, { ...options, projectId: null });
}

export interface ProjectRow {
  id: string;
  name: string;
  path: string;
  status: ProjectStatus;
  created_at: string;
}

export interface ClientRow {
  id: string;
  name: string;
  public_key: string;
  scope: ClientScope;
  kind: ClientKind;
  paired_at: string;
  last_seen_at: string | null;
  revoked_at: string | null;
}

export interface PairingCodeRow {
  id: string;
  scope: ClientScope;
}

export function getProject(db: Db, id: string): ProjectRow | null {
  return (db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as ProjectRow | undefined) ?? null;
}

export function findActiveProjectByPath(db: Db, path: string): ProjectRow | null {
  return (
    (db.prepare(`SELECT * FROM projects WHERE path = ? AND status != 'archived'`).get(path) as
      | ProjectRow
      | undefined) ?? null
  );
}

export function listProjects(db: Db): ProjectSummary[] {
  const rows = db.prepare('SELECT * FROM projects ORDER BY created_at, id').all() as ProjectRow[];
  return rows.map((r) => ({ id: r.id, name: r.name, path: r.path, status: r.status, createdAt: r.created_at }));
}

export function getClient(db: Db, id: string): ClientRow | null {
  return (db.prepare('SELECT * FROM clients WHERE id = ?').get(id) as ClientRow | undefined) ?? null;
}

export function listLiveLocalClients(db: Db): string[] {
  const rows = db.prepare(`SELECT id FROM clients WHERE kind = 'local' AND revoked_at IS NULL`).all() as { id: string }[];
  return rows.map((r) => r.id);
}

export function listClients(db: Db): ClientSummary[] {
  const rows = db.prepare('SELECT * FROM clients ORDER BY paired_at, id').all() as ClientRow[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    scope: r.scope,
    kind: r.kind,
    pairedAt: r.paired_at,
    lastSeenAt: r.last_seen_at,
    revoked: r.revoked_at !== null,
  }));
}

/** A code that can still be used at `now`: not used, not expired, not voided by wrong guesses. */
export function findUsableCode(db: Db, codeHash: string, now: string): PairingCodeRow | null {
  return (
    (db
      .prepare(
        `SELECT id, scope FROM pairing_codes
         WHERE code_hash = ? AND used_at IS NULL AND expires_at > ? AND failed_attempts < ?`,
      )
      .get(codeHash, now, MAX_PAIRING_FAILURES) as PairingCodeRow | undefined) ?? null
  );
}

export function hasOpenCodes(db: Db, now: string): boolean {
  return (
    db
      .prepare('SELECT 1 FROM pairing_codes WHERE used_at IS NULL AND expires_at > ? AND failed_attempts < ? LIMIT 1')
      .get(now, MAX_PAIRING_FAILURES) !== undefined
  );
}
