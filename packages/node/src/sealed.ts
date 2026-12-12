import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';

/**
 * Plan 3.6: all secrets go in a sealed store; clients get "is set" flags, never values.
 *
 * Each value is sealed with AES-256-GCM under one store key, and bound to its name and its use
 * (for a service key, the address it may be sent to), so a value copied into another row, or a
 * row whose use was changed behind Warsha's back, does not open.
 *
 * The store key is a random file that only this user account can read (mode 600, in a folder
 * of mode 700), kept in the node's data folder, which agents' sandboxes hide. That protects
 * against other accounts on the computer and against agents in a sandbox. It does not protect
 * against a program running as the same user outside a sandbox: the desktop app (stage 12) can
 * move the key into the system keyring. The key is never replaced while sealed values exist.
 */

const ALGORITHM = 'aes-256-gcm';
const CHECK_REF = '__check__';
const CHECK_TEXT = 'warsha sealed store';

export type SealedState = { state: 'ok' } | { state: 'lost'; reason: string };

export interface SealedEntry {
  ref: string;
  use: string;
  updatedAt: string;
}

function seal(key: Buffer, ref: string, use: string, value: string): { nonce: Buffer; box: Buffer } {
  const nonce = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, key, nonce);
  cipher.setAAD(Buffer.from(`${ref}\n${use}`, 'utf8'));
  const box = Buffer.concat([cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return { nonce, box };
}

function unseal(key: Buffer, ref: string, use: string, nonce: Buffer, box: Buffer): string | null {
  if (box.length < 16) return null;
  try {
    const decipher = createDecipheriv(ALGORITHM, key, nonce);
    decipher.setAAD(Buffer.from(`${ref}\n${use}`, 'utf8'));
    decipher.setAuthTag(box.subarray(box.length - 16));
    return Buffer.concat([decipher.update(box.subarray(0, box.length - 16)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export class SealedStore {
  private readonly db: Database.Database;
  private key: Buffer | null = null;
  private status: SealedState = { state: 'ok' };

  constructor(
    dbPath: string,
    private readonly keyPath: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.exec(`CREATE TABLE IF NOT EXISTS sealed (
      ref        TEXT PRIMARY KEY,
      use        TEXT NOT NULL,
      nonce      BLOB NOT NULL,
      box        BLOB NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT`);
    try {
      chmodSync(dbPath, 0o600);
    } catch {
      // Not every file system keeps modes; the folder's mode still applies.
    }
    this.loadKey();
  }

  private loadKey(): void {
    const rows = (this.db.prepare('SELECT COUNT(*) AS n FROM sealed').get() as { n: number }).n;
    if (existsSync(this.keyPath)) {
      const key = readFileSync(this.keyPath);
      if (key.length !== 32) {
        this.status = { state: 'lost', reason: 'The store key file is damaged, so sealed values cannot be opened.' };
        return;
      }
      const check = this.db.prepare('SELECT use, nonce, box FROM sealed WHERE ref = ?').get(CHECK_REF) as { use: string; nonce: Buffer; box: Buffer } | undefined;
      if (check && unseal(key, CHECK_REF, check.use, check.nonce, check.box) !== CHECK_TEXT) {
        this.status = { state: 'lost', reason: 'The store key does not open the sealed values. It was replaced or the values were copied from another computer.' };
        return;
      }
      this.key = key;
      if (!check) this.write(CHECK_REF, 'check', CHECK_TEXT);
      return;
    }
    if (rows > 0) {
      // Never make a new key over values the old one sealed: they would be lost for good.
      this.status = { state: 'lost', reason: 'The store key file is missing, so sealed values cannot be opened. Restore it, or clear the sealed values and enter them again.' };
      return;
    }
    const key = randomBytes(32);
    mkdirSync(dirname(this.keyPath), { recursive: true, mode: 0o700 });
    chmodSafe(dirname(this.keyPath), 0o700);
    writeFileSync(this.keyPath, key, { mode: 0o600, flag: 'wx' });
    this.key = key;
    this.write(CHECK_REF, 'check', CHECK_TEXT);
  }

  get state(): SealedState {
    return this.status;
  }

  private write(ref: string, use: string, value: string): void {
    if (!this.key) throw new Error(this.status.state === 'lost' ? this.status.reason : 'The sealed store is not open.');
    const { nonce, box } = seal(this.key, ref, use, value);
    this.db
      .prepare('INSERT INTO sealed (ref, use, nonce, box, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (ref) DO UPDATE SET use = excluded.use, nonce = excluded.nonce, box = excluded.box, updated_at = excluded.updated_at')
      .run(ref, use, nonce, box, this.now().toISOString());
  }

  /** Seals a value under a name, for one use. Replaces what was there. */
  set(ref: string, use: string, value: string): void {
    if (ref === CHECK_REF) throw new Error('That name is kept for the store itself.');
    this.write(ref, use, value);
  }

  /** The value, only when asked for the use it was sealed for. Null otherwise. */
  open(ref: string, use: string): string | null {
    if (!this.key || ref === CHECK_REF) return null;
    const row = this.db.prepare('SELECT use, nonce, box FROM sealed WHERE ref = ?').get(ref) as { use: string; nonce: Buffer; box: Buffer } | undefined;
    if (!row || row.use !== use) return null;
    return unseal(this.key, ref, use, row.nonce, row.box);
  }

  has(ref: string): boolean {
    return ref !== CHECK_REF && this.db.prepare('SELECT 1 FROM sealed WHERE ref = ?').get(ref) !== undefined;
  }

  remove(ref: string): void {
    if (ref !== CHECK_REF) this.db.prepare('DELETE FROM sealed WHERE ref = ?').run(ref);
  }

  /** Names and uses, never values. */
  list(): SealedEntry[] {
    return (this.db.prepare('SELECT ref, use, updated_at FROM sealed WHERE ref != ? ORDER BY ref').all(CHECK_REF) as { ref: string; use: string; updated_at: string }[]).map((r) => ({
      ref: r.ref,
      use: r.use,
      updatedAt: r.updated_at,
    }));
  }

  /** After a lost key: throws every sealed value away and starts again with a new key. */
  clearLost(): void {
    if (this.status.state !== 'lost') return;
    this.db.exec('DELETE FROM sealed');
    if (existsSync(this.keyPath)) writeFileSync(`${this.keyPath}.lost-${Date.now()}`, readFileSync(this.keyPath), { mode: 0o600 });
    const key = randomBytes(32);
    mkdirSync(dirname(this.keyPath), { recursive: true, mode: 0o700 });
    writeFileSync(this.keyPath, key, { mode: 0o600 });
    this.key = key;
    this.status = { state: 'ok' };
    this.write(CHECK_REF, 'check', CHECK_TEXT);
  }

  close(): void {
    this.db.close();
  }
}

function chmodSafe(path: string, mode: number): void {
  try {
    chmodSync(path, mode);
  } catch {
    // As above.
  }
}
