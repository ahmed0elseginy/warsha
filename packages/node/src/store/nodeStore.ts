import { DEFAULT_NOTIFICATIONS, type Notifications } from '@warsha/contracts';
import type {
  ClientKind,
  ClientScope,
  ClientSummary,
  NodeEventType,
  PersonSummary,
  ServiceSummary,
  ServiceTemplate,
  SkillGrant,
  SkillRef,
  SkillSummary,
  ToolServerKind,
  ToolServerSummary,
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
    `
    CREATE TABLE settings (
      key      TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      value    TEXT NOT NULL
    ) STRICT;

    CREATE TABLE push_subscriptions (
      client_id  TEXT PRIMARY KEY,
      owner_id   TEXT NOT NULL,
      endpoint   TEXT NOT NULL,
      p256dh     TEXT NOT NULL,
      auth       TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    `,
    `
    CREATE TABLE services (
      id           TEXT PRIMARY KEY,
      owner_id     TEXT NOT NULL,
      template     TEXT NOT NULL,
      label        TEXT NOT NULL,
      base_url     TEXT NOT NULL,
      created_at   TEXT NOT NULL,
      key_set_at   TEXT,
      last_used_at TEXT,
      check_json   TEXT
    ) STRICT;

    CREATE TABLE service_grants (
      service_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      agent_id   TEXT NOT NULL,
      PRIMARY KEY (service_id, project_id, agent_id)
    ) STRICT;
    `,
    `
    CREATE TABLE skills (
      id          TEXT PRIMARY KEY,
      owner_id    TEXT NOT NULL,
      name        TEXT NOT NULL,
      description TEXT NOT NULL,
      body        TEXT NOT NULL,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    ) STRICT;

    CREATE TABLE skill_grants (
      skill      TEXT NOT NULL,
      project_id TEXT NOT NULL,
      agent_id   TEXT NOT NULL,
      PRIMARY KEY (skill, project_id, agent_id)
    ) STRICT;
    `,
    `
    CREATE TABLE tool_servers (
      id           TEXT PRIMARY KEY,
      owner_id     TEXT NOT NULL,
      kind         TEXT NOT NULL,
      label        TEXT NOT NULL,
      command_json TEXT NOT NULL,
      url          TEXT,
      created_at   TEXT NOT NULL,
      key_set_at   TEXT,
      check_json   TEXT
    ) STRICT;

    CREATE TABLE tool_server_grants (
      server_id  TEXT NOT NULL,
      project_id TEXT NOT NULL,
      agent_id   TEXT NOT NULL,
      PRIMARY KEY (server_id, project_id, agent_id)
    ) STRICT;
    `,
    `
    CREATE TABLE people (
      id            TEXT PRIMARY KEY,
      owner_id      TEXT NOT NULL,
      name          TEXT NOT NULL,
      role          TEXT NOT NULL,
      projects_json TEXT NOT NULL,
      added_at      TEXT NOT NULL
    ) STRICT;
    ALTER TABLE clients ADD COLUMN person_id TEXT;
    ALTER TABLE pairing_codes ADD COLUMN person_id TEXT;
    `,
  ],
  projectionTables: ['projects', 'clients', 'pairing_codes', 'settings', 'push_subscriptions', 'services', 'service_grants', 'skills', 'skill_grants', 'tool_servers', 'tool_server_grants', 'people'],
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
        'INSERT INTO pairing_codes (id, owner_id, code_hash, scope, created_at, expires_at, person_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(e.payload.codeId, e.ownerId, e.payload.codeHash, e.payload.scope, e.at, e.payload.expiresAt, e.payload.personId ?? null);
    },
    'pairing.failed': (db, e) => {
      db.prepare(
        'UPDATE pairing_codes SET failed_attempts = failed_attempts + 1 WHERE used_at IS NULL AND expires_at > ?',
      ).run(e.at);
    },
    'client.paired': (db, e) => {
      const p = e.payload;
      db.prepare(
        'INSERT INTO clients (id, owner_id, name, public_key, scope, kind, paired_at, person_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(p.clientId, e.ownerId, p.name, p.publicKey, p.scope, p.kind, e.at, p.personId ?? null);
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
      db.prepare('DELETE FROM push_subscriptions WHERE client_id = ?').run(e.payload.clientId);
    },
    'person.added': (db, e) => {
      const p = e.payload;
      db.prepare('INSERT INTO people (id, owner_id, name, role, projects_json, added_at) VALUES (?, ?, ?, ?, ?, ?)').run(p.personId, e.ownerId, p.name, p.role, JSON.stringify(p.projects), e.at);
    },
    'person.changed': (db, e) => {
      const p = e.payload;
      db.prepare('UPDATE people SET role = ?, projects_json = ? WHERE id = ?').run(p.role, JSON.stringify(p.projects), p.personId);
    },
    'person.removed': (db, e) => {
      db.prepare('DELETE FROM people WHERE id = ?').run(e.payload.personId);
      // An open invite ends with them; their devices are revoked by events of their own.
      db.prepare('UPDATE pairing_codes SET expires_at = ? WHERE person_id = ? AND used_at IS NULL AND expires_at > ?').run(e.at, e.payload.personId, e.at);
    },
    // The invite's code row says it all; this event only tells devices when it ends.
    'person.invited': () => {},
    'network.set': (db, e) => setSetting(db, e.ownerId, 'network', e.payload),
    'relay.set': (db, e) => setSetting(db, e.ownerId, 'relay', e.payload),
    'relay.secret_set': (db, e) => setSetting(db, e.ownerId, 'relay_secret', e.payload),
    'notifications.set': (db, e) => setSetting(db, e.ownerId, 'notifications', e.payload.notifications),
    'service.added': (db, e) => {
      const p = e.payload;
      db.prepare('INSERT INTO services (id, owner_id, template, label, base_url, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(p.serviceId, e.ownerId, p.template, p.label, p.baseUrl, e.at);
    },
    'service.edited': (db, e) => {
      db.prepare('UPDATE services SET label = ?, base_url = ? WHERE id = ?').run(e.payload.label, e.payload.baseUrl, e.payload.serviceId);
    },
    'service.key_set': (db, e) => {
      db.prepare('UPDATE services SET key_set_at = ?, check_json = NULL WHERE id = ?').run(e.at, e.payload.serviceId);
    },
    'service.removed': (db, e) => {
      db.prepare('DELETE FROM services WHERE id = ?').run(e.payload.serviceId);
      db.prepare('DELETE FROM service_grants WHERE service_id = ?').run(e.payload.serviceId);
    },
    'service.granted': (db, e) => {
      const p = e.payload;
      if (p.allowed) db.prepare('INSERT OR IGNORE INTO service_grants (service_id, project_id, agent_id) VALUES (?, ?, ?)').run(p.serviceId, p.projectId, p.agentId);
      else db.prepare('DELETE FROM service_grants WHERE service_id = ? AND project_id = ? AND agent_id = ?').run(p.serviceId, p.projectId, p.agentId);
    },
    'service.checked': (db, e) => {
      db.prepare('UPDATE services SET check_json = ? WHERE id = ?').run(JSON.stringify({ ok: e.payload.ok, detail: e.payload.detail, at: e.at }), e.payload.serviceId);
    },
    'toolserver.added': (db, e) => {
      const p = e.payload;
      db.prepare('INSERT INTO tool_servers (id, owner_id, kind, label, command_json, url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(p.serverId, e.ownerId, p.kind, p.label, JSON.stringify(p.command), p.url, e.at);
    },
    'toolserver.key_set': (db, e) => {
      db.prepare('UPDATE tool_servers SET key_set_at = ?, check_json = NULL WHERE id = ?').run(e.at, e.payload.serverId);
    },
    'toolserver.removed': (db, e) => {
      db.prepare('DELETE FROM tool_servers WHERE id = ?').run(e.payload.serverId);
      db.prepare('DELETE FROM tool_server_grants WHERE server_id = ?').run(e.payload.serverId);
    },
    'toolserver.granted': (db, e) => {
      const p = e.payload;
      if (p.allowed) db.prepare('INSERT OR IGNORE INTO tool_server_grants (server_id, project_id, agent_id) VALUES (?, ?, ?)').run(p.serverId, p.projectId, p.agentId);
      else db.prepare('DELETE FROM tool_server_grants WHERE server_id = ? AND project_id = ? AND agent_id = ?').run(p.serverId, p.projectId, p.agentId);
    },
    'toolserver.checked': (db, e) => {
      const p = e.payload;
      db.prepare('UPDATE tool_servers SET check_json = ? WHERE id = ?').run(JSON.stringify({ ok: p.ok, detail: p.detail, tools: p.tools, at: e.at }), p.serverId);
    },
    'skill.added': (db, e) => {
      const p = e.payload;
      db.prepare('INSERT INTO skills (id, owner_id, name, description, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(p.skillId, e.ownerId, p.name, p.description, p.body, e.at, e.at);
    },
    'skill.edited': (db, e) => {
      const p = e.payload;
      db.prepare('UPDATE skills SET name = ?, description = ?, body = ?, updated_at = ? WHERE id = ?').run(p.name, p.description, p.body, e.at, p.skillId);
    },
    'skill.removed': (db, e) => {
      db.prepare('DELETE FROM skills WHERE id = ?').run(e.payload.skillId);
      db.prepare('DELETE FROM skill_grants WHERE skill = ?').run(`mine:${e.payload.skillId}`);
    },
    'skill.granted': (db, e) => {
      const p = e.payload;
      if (p.allowed) db.prepare('INSERT OR IGNORE INTO skill_grants (skill, project_id, agent_id) VALUES (?, ?, ?)').run(p.skill, p.projectId, p.agentId);
      else db.prepare('DELETE FROM skill_grants WHERE skill = ? AND project_id = ? AND agent_id = ?').run(p.skill, p.projectId, p.agentId);
    },
    'service.used': (db, e) => {
      db.prepare('UPDATE services SET last_used_at = ? WHERE id = ?').run(e.at, e.payload.serviceId);
    },
    'push.subscribed': (db, e) => {
      const p = e.payload;
      db.prepare(
        `INSERT INTO push_subscriptions (client_id, owner_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (client_id) DO UPDATE SET endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth = excluded.auth, created_at = excluded.created_at`,
      ).run(p.clientId, e.ownerId, p.endpoint, p.p256dh, p.auth, e.at);
    },
    'push.unsubscribed': (db, e) => {
      db.prepare('DELETE FROM push_subscriptions WHERE client_id = ?').run(e.payload.clientId);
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
  person_id: string | null;
}

export interface PairingCodeRow {
  id: string;
  scope: ClientScope;
  person_id: string | null;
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

function setSetting(db: Db, ownerId: string, key: string, value: unknown): void {
  db.prepare('INSERT INTO settings (key, owner_id, value) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(
    key,
    ownerId,
    JSON.stringify(value),
  );
}

function getSetting<T extends object>(db: Db, key: string, fallback: T): T {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? { ...fallback, ...(JSON.parse(row.value) as Partial<T>) } : fallback;
}

export function networkSetting(db: Db): { lan: boolean } {
  return getSetting(db, 'network', { lan: false });
}

export function relaySetting(db: Db): { url: string | null; secret: string } {
  return { ...getSetting(db, 'relay', { url: null as string | null }), ...getSetting(db, 'relay_secret', { secret: '' }) };
}

export function notificationSetting(db: Db): Notifications {
  return getSetting(db, 'notifications', DEFAULT_NOTIFICATIONS);
}

export interface PushSubscriptionRow {
  client_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * Subscriptions of devices that may still be told about this project: paired, not revoked,
 * Answer or Operate. A teammate's device counts only while they see the project, with the role
 * they have now.
 */
export function pushTargets(db: Db, projectId: string): PushSubscriptionRow[] {
  const rows = db
    .prepare(
      `SELECT s.client_id, s.endpoint, s.p256dh, s.auth, c.scope, c.person_id, p.role, p.projects_json FROM push_subscriptions s
       JOIN clients c ON c.id = s.client_id LEFT JOIN people p ON p.id = c.person_id
       WHERE c.revoked_at IS NULL`,
    )
    .all() as (PushSubscriptionRow & { scope: ClientScope; person_id: string | null; role: ClientScope | null; projects_json: string | null })[];
  return rows
    .filter((r) => {
      if (r.person_id === null) return r.scope === 'answer' || r.scope === 'operate';
      if (r.role === null || r.projects_json === null) return false;
      return (r.role === 'answer' || r.role === 'operate') && (JSON.parse(r.projects_json) as string[]).includes(projectId);
    })
    .map((r) => ({ client_id: r.client_id, endpoint: r.endpoint, p256dh: r.p256dh, auth: r.auth }));
}

export function hasPushSubscription(db: Db, clientId: string): boolean {
  return db.prepare('SELECT 1 FROM push_subscriptions WHERE client_id = ?').get(clientId) !== undefined;
}

export function listClients(db: Db): ClientSummary[] {
  // A teammate's devices have the person's role as it is now.
  const rows = db.prepare('SELECT c.*, COALESCE(p.role, c.scope) AS scope FROM clients c LEFT JOIN people p ON p.id = c.person_id ORDER BY c.paired_at, c.id').all() as ClientRow[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    scope: r.scope,
    kind: r.kind,
    pairedAt: r.paired_at,
    lastSeenAt: r.last_seen_at,
    revoked: r.revoked_at !== null,
    personId: r.person_id,
  }));
}

/** A teammate, as access checks need them. */
export interface Person {
  id: string;
  name: string;
  role: ClientScope;
  projects: string[];
}

interface PersonRow {
  id: string;
  name: string;
  role: ClientScope;
  projects_json: string;
  added_at: string;
}

const toPerson = (r: PersonRow): Person => ({ id: r.id, name: r.name, role: r.role, projects: JSON.parse(r.projects_json) as string[] });

export function getPerson(db: Db, id: string): Person | null {
  const row = db.prepare('SELECT * FROM people WHERE id = ?').get(id) as PersonRow | undefined;
  return row ? toPerson(row) : null;
}

export function listPeople(db: Db, now: string): PersonSummary[] {
  const rows = db.prepare('SELECT * FROM people ORDER BY added_at, id').all() as PersonRow[];
  return rows.map((r) => {
    const invite = db.prepare('SELECT MAX(expires_at) AS at FROM pairing_codes WHERE person_id = ? AND used_at IS NULL AND expires_at > ? AND failed_attempts < ?').get(r.id, now, MAX_PAIRING_FAILURES) as { at: string | null };
    const devices = db.prepare('SELECT COUNT(*) AS n, MAX(last_seen_at) AS seen FROM clients WHERE person_id = ?').get(r.id) as { n: number; seen: string | null };
    return { ...toPerson(r), addedAt: r.added_at, inviteExpiresAt: invite.at, joined: devices.n > 0, lastSeenAt: devices.seen };
  });
}

/** Live devices of one person. */
export function personClients(db: Db, personId: string): string[] {
  return (db.prepare('SELECT id FROM clients WHERE person_id = ? AND revoked_at IS NULL').all(personId) as { id: string }[]).map((r) => r.id);
}

/** A code that can still be used at `now`: not used, not expired, not voided by wrong guesses. */
export function findUsableCode(db: Db, codeHash: string, now: string): PairingCodeRow | null {
  return (
    (db
      .prepare(
        `SELECT id, scope, person_id FROM pairing_codes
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

interface ServiceRow {
  id: string;
  template: ServiceTemplate;
  label: string;
  base_url: string;
  created_at: string;
  key_set_at: string | null;
  last_used_at: string | null;
  check_json: string | null;
}

/** Services as clients see them. Whether a key is set comes from the sealed store. */
export function listServices(db: Db, hasKey: (serviceId: string) => boolean): ServiceSummary[] {
  const rows = db.prepare('SELECT * FROM services ORDER BY created_at, id').all() as ServiceRow[];
  const grants = db.prepare('SELECT service_id, project_id, agent_id FROM service_grants ORDER BY project_id, agent_id').all() as { service_id: string; project_id: string; agent_id: string }[];
  return rows.map((r) => ({
    id: r.id,
    template: r.template,
    label: r.label,
    baseUrl: r.base_url,
    createdAt: r.created_at,
    hasKey: hasKey(r.id),
    keySetAt: r.key_set_at,
    lastUsedAt: r.last_used_at,
    check: r.check_json ? (JSON.parse(r.check_json) as ServiceSummary['check']) : null,
    grants: grants.filter((g) => g.service_id === r.id).map((g) => ({ projectId: g.project_id, agentId: g.agent_id })),
  }));
}

export function getService(db: Db, serviceId: string): { id: string; template: ServiceTemplate; label: string; baseUrl: string } | null {
  const row = db.prepare('SELECT id, template, label, base_url FROM services WHERE id = ?').get(serviceId) as Pick<ServiceRow, 'id' | 'template' | 'label' | 'base_url'> | undefined;
  return row ? { id: row.id, template: row.template, label: row.label, baseUrl: row.base_url } : null;
}

/** The services one agent of one project may use. */
export function grantedServices(db: Db, projectId: string, agentId: string): { id: string; template: ServiceTemplate; label: string; baseUrl: string }[] {
  const rows = db
    .prepare('SELECT s.id, s.template, s.label, s.base_url FROM services s JOIN service_grants g ON g.service_id = s.id WHERE g.project_id = ? AND g.agent_id = ? ORDER BY s.label')
    .all(projectId, agentId) as Pick<ServiceRow, 'id' | 'template' | 'label' | 'base_url'>[];
  return rows.map((r) => ({ id: r.id, template: r.template, label: r.label, baseUrl: r.base_url }));
}

interface SkillRow {
  id: string;
  name: string;
  description: string;
  body: string;
  created_at: string;
  updated_at: string;
}

export function listSkills(db: Db): SkillSummary[] {
  const rows = db.prepare('SELECT id, name, description, body, created_at, updated_at FROM skills ORDER BY name COLLATE NOCASE, id').all() as SkillRow[];
  return rows.map((r) => ({ id: r.id, name: r.name, description: r.description, body: r.body, createdAt: r.created_at, updatedAt: r.updated_at }));
}

export function getSkill(db: Db, skillId: string): SkillSummary | null {
  return listSkills(db).find((s) => s.id === skillId) ?? null;
}

export function listSkillGrants(db: Db): SkillGrant[] {
  const rows = db.prepare('SELECT skill, project_id, agent_id FROM skill_grants ORDER BY skill, project_id, agent_id').all() as { skill: SkillRef; project_id: string; agent_id: string }[];
  return rows.map((r) => ({ skill: r.skill, projectId: r.project_id, agentId: r.agent_id }));
}

/** The skills one agent of one project was given, by reference. */
export function grantedSkills(db: Db, projectId: string, agentId: string): SkillRef[] {
  const rows = db.prepare('SELECT skill FROM skill_grants WHERE project_id = ? AND agent_id = ? ORDER BY skill').all(projectId, agentId) as { skill: SkillRef }[];
  return rows.map((r) => r.skill);
}

interface ToolServerRow {
  id: string;
  kind: ToolServerKind;
  label: string;
  command_json: string;
  url: string | null;
  created_at: string;
  key_set_at: string | null;
  check_json: string | null;
}

/** A tool server as the node uses it. */
export interface ToolServer {
  id: string;
  kind: ToolServerKind;
  label: string;
  command: string[];
  url: string | null;
  /** The tools it offered at its last test that worked. */
  tools: string[];
}

const toServer = (r: ToolServerRow): ToolServer => {
  const check = r.check_json ? (JSON.parse(r.check_json) as { ok: boolean; tools?: string[] }) : null;
  return { id: r.id, kind: r.kind, label: r.label, command: JSON.parse(r.command_json) as string[], url: r.url, tools: check?.ok ? (check.tools ?? []) : [] };
};

export function listToolServers(db: Db, hasKey: (serverId: string) => boolean): ToolServerSummary[] {
  const rows = db.prepare('SELECT * FROM tool_servers ORDER BY label COLLATE NOCASE, id').all() as ToolServerRow[];
  const grants = db.prepare('SELECT server_id, project_id, agent_id FROM tool_server_grants ORDER BY project_id, agent_id').all() as { server_id: string; project_id: string; agent_id: string }[];
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    label: r.label,
    command: JSON.parse(r.command_json) as string[],
    url: r.url,
    hasKey: hasKey(r.id),
    createdAt: r.created_at,
    check: r.check_json ? (JSON.parse(r.check_json) as ToolServerSummary['check']) : null,
    grants: grants.filter((g) => g.server_id === r.id).map((g) => ({ projectId: g.project_id, agentId: g.agent_id })),
  }));
}

export function getToolServer(db: Db, serverId: string): ToolServer | null {
  const row = db.prepare('SELECT * FROM tool_servers WHERE id = ?').get(serverId) as ToolServerRow | undefined;
  return row ? toServer(row) : null;
}

/** The tool servers one agent of one project may use. */
export function grantedToolServers(db: Db, projectId: string, agentId: string): ToolServer[] {
  const rows = db
    .prepare('SELECT t.* FROM tool_servers t JOIN tool_server_grants g ON g.server_id = t.id WHERE g.project_id = ? AND g.agent_id = ? ORDER BY t.label COLLATE NOCASE, t.id')
    .all(projectId, agentId) as ToolServerRow[];
  return rows.map(toServer);
}
