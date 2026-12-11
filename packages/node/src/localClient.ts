import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { generateKeyPair, type Identity } from '@warsha/client-runtime';
import { z } from 'zod';
import type { NodeCore } from './core.js';
import { files } from './paths.js';

const StoredIdentity = z.object({
  clientId: z.string().min(1),
  publicKey: z.string().min(1),
  privateKey: z.record(z.string(), z.unknown()),
});

/** The identity the command line on this machine uses, or null when there is none yet. */
export function readLocalIdentity(dataDir: string): Identity | null {
  const file = files.localClient(dataDir);
  if (!existsSync(file)) return null;
  const parsed = StoredIdentity.safeParse(JSON.parse(readFileSync(file, 'utf8')));
  return parsed.success ? (parsed.data) : null;
}

/**
 * The command line is a client like any other: it signs in with a key. This creates that
 * key on first start, readable only by the user who runs the node. Whoever can read the
 * data folder can already read the databases, so the file grants nothing new.
 */
export async function ensureLocalIdentity(core: NodeCore): Promise<Identity> {
  let existing: Identity | null;
  try {
    existing = readLocalIdentity(core.dataDir);
  } catch {
    // An unreadable file is replaced below, the same as a missing one.
    existing = null;
  }
  if (existing && core.isLiveClient(existing.clientId, existing.publicKey)) return existing;

  const keys = await generateKeyPair();
  const identity: Identity = { clientId: core.registerLocalClient(keys.publicKey), ...keys };
  const file = files.localClient(core.dataDir);
  writeFileSync(file, `${JSON.stringify(identity, null, 2)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return identity;
}
