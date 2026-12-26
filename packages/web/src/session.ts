import { createWarshaStore, NodeClient, pairWithNode, peekInvite, type Identity, type InviteInfo, type NodeAddress, type WarshaStore } from '@warsha/client-runtime';

const IDENTITY_KEY = 'warsha.identity';
const COMPUTERS_KEY = 'warsha.computers';
const ACTIVE_KEY = 'warsha.active';
const CHANGED = 'warsha-computers';

export const NODE_URL = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;

/** The node that served this page, as opposed to one reached through a relay. */
export const HOME = 'home';

/**
 * A computer this browser is paired with: the node that served the page, or one reached
 * through a relay, by the identity key it showed when pairing.
 */
export interface Computer {
  id: string;
  /** What the computer calls itself; empty until it has been reached once. */
  name: string;
  address: NodeAddress;
  identity: Identity;
}

export interface Session {
  computer: Computer;
  identity: Identity;
  client: NodeClient;
  warsha: WarshaStore;
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    // Unreadable storage is the same as not being paired: the pairing screen follows.
    return fallback;
  }
}

export function loadIdentity(): Identity | null {
  return read<Identity | null>(IDENTITY_KEY, null);
}

/** Computers reached through a relay. */
function relayComputers(): Computer[] {
  return read<Computer[]>(COMPUTERS_KEY, []).filter((c) => typeof c.address === 'object');
}

/** Every computer this browser can open, the page's own node first. */
export function loadComputers(onRelay: boolean): Computer[] {
  const identity = onRelay ? null : loadIdentity();
  const home: Computer[] = identity ? [{ id: HOME, name: read<string>('warsha.home_name', ''), address: NODE_URL, identity }] : [];
  return [...home, ...relayComputers()];
}

export function activeComputer(onRelay: boolean): Computer | null {
  const all = loadComputers(onRelay);
  const wanted = localStorage.getItem(ACTIVE_KEY);
  return all.find((c) => c.id === wanted) ?? all[0] ?? null;
}

function changed(): void {
  window.dispatchEvent(new Event(CHANGED));
}

export function onComputersChanged(listener: () => void): () => void {
  // Another tab writes other things too (the theme, the last project): only the pairing keys count.
  const stored = (event: StorageEvent): void => {
    if (event.key === null || event.key === IDENTITY_KEY || event.key === COMPUTERS_KEY || event.key === ACTIVE_KEY) listener();
  };
  window.addEventListener(CHANGED, listener);
  window.addEventListener('storage', stored);
  return () => {
    window.removeEventListener(CHANGED, listener);
    window.removeEventListener('storage', stored);
  };
}

/** The same computer, paired the same way: its open connection can stay. */
export function sameComputer(a: Computer | null, b: Computer | null): boolean {
  return a !== null && b !== null && a.id === b.id && a.identity.clientId === b.identity.clientId && JSON.stringify(a.address) === JSON.stringify(b.address);
}

export function switchComputer(id: string): void {
  localStorage.setItem(ACTIVE_KEY, id);
  // Back to the start, which opens that computer's last project or its first-run steps.
  location.hash = '#/';
  changed();
}

/** Keeps the name a computer gave, so the list can show it while it is away. */
export function rememberName(id: string, name: string): void {
  if (id === HOME) {
    if (read<string>('warsha.home_name', '') !== name) localStorage.setItem('warsha.home_name', JSON.stringify(name));
    return;
  }
  const all = relayComputers();
  const found = all.find((c) => c.id === id);
  if (!found || found.name === name) return;
  found.name = name;
  localStorage.setItem(COMPUTERS_KEY, JSON.stringify(all));
}

/** Forgets the keys for a computer. It must be paired again to be opened. */
export function forgetComputer(id: string): void {
  if (id === HOME) localStorage.removeItem(IDENTITY_KEY);
  else localStorage.setItem(COMPUTERS_KEY, JSON.stringify(relayComputers().filter((c) => c.id !== id)));
  if (localStorage.getItem(ACTIVE_KEY) === id) localStorage.removeItem(ACTIVE_KEY);
  changed();
}

let current: Computer | null = null;

/** Forgets the computer open now, as Settings' "Unpair this browser" does. */
export function forgetCurrent(): void {
  if (current) forgetComputer(current.id);
}

export function openSession(computer: Computer): Session {
  current = computer;
  const client = new NodeClient({ url: computer.address, identity: computer.identity });
  const warsha = createWarshaStore(client);
  client.connect();
  return { computer, identity: computer.identity, client, warsha };
}

function deviceName(): string {
  const ua = navigator.userAgent;
  const browser = /Firefox/.test(ua) ? 'Firefox' : /Edg\//.test(ua) ? 'Edge' : /Chrome/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : 'Browser';
  const system = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return system ? `${browser} on ${system}` : browser;
}

/**
 * Pairs this browser using a one-time code and keeps the new keys. With `nodeKey` the
 * computer is reached through the relay that served this page, and must prove that key.
 */
export async function pair(code: string, nodeKey: string | null = null, name?: string): Promise<Computer> {
  const address: NodeAddress = nodeKey ? { relay: location.origin, nodeKey } : NODE_URL;
  const paired = await pairWithNode({ url: address, code: code.trim().toUpperCase(), deviceName: name?.trim() || deviceName() });
  const identity: Identity = { clientId: paired.clientId, publicKey: paired.publicKey, privateKey: paired.privateKey };
  let computer: Computer;
  if (nodeKey) {
    computer = { id: nodeKey, name: '', address, identity };
    localStorage.setItem(COMPUTERS_KEY, JSON.stringify([...relayComputers().filter((c) => c.id !== nodeKey), computer]));
  } else {
    computer = { id: HOME, name: '', address, identity };
    localStorage.setItem(IDENTITY_KEY, JSON.stringify(identity));
  }
  localStorage.setItem(ACTIVE_KEY, computer.id);
  return computer;
}

/** What an invite offers, before joining with it; null for a plain pairing code. */
export function peek(code: string, nodeKey: string | null = null): Promise<InviteInfo | null> {
  const address: NodeAddress = nodeKey ? { relay: location.origin, nodeKey } : NODE_URL;
  return peekInvite({ url: address, code: code.trim().toUpperCase() });
}

/** The name a browser gives itself when the person does not name it. */
export const defaultDeviceName = (): string => deviceName();

/** Whether this page was served by a relay rather than by a node. Asked once. */
export async function servedByRelay(): Promise<boolean> {
  try {
    const response = await fetch('/relay.json', { cache: 'no-store' });
    if (!response.ok) return false;
    return ((await response.json()) as { relay?: unknown }).relay === true;
  } catch {
    return false;
  }
}
