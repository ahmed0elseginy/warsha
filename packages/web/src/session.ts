import { createWarshaStore, NodeClient, pairWithNode, type Identity, type WarshaStore } from '@warsha/client-runtime';

const IDENTITY_KEY = 'warsha.identity';

export const NODE_URL = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;

export interface Session {
  identity: Identity;
  client: NodeClient;
  warsha: WarshaStore;
}

export function loadIdentity(): Identity | null {
  try {
    const raw = localStorage.getItem(IDENTITY_KEY);
    return raw ? (JSON.parse(raw) as Identity) : null;
  } catch {
    // Unreadable storage is the same as not being paired: the pairing screen follows.
    return null;
  }
}

export function forgetIdentity(): void {
  localStorage.removeItem(IDENTITY_KEY);
}

export function openSession(identity: Identity): Session {
  const client = new NodeClient({ url: NODE_URL, identity });
  const warsha = createWarshaStore(client);
  client.connect();
  return { identity, client, warsha };
}

function deviceName(): string {
  const ua = navigator.userAgent;
  const browser = /Firefox/.test(ua) ? 'Firefox' : /Edg\//.test(ua) ? 'Edge' : /Chrome/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : 'Browser';
  const system = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return system ? `${browser} on ${system}` : browser;
}

/** Pairs this browser with the node using a one-time code, and keeps the new identity. */
export async function pair(code: string): Promise<Identity> {
  const paired = await pairWithNode({ url: NODE_URL, code: code.trim().toUpperCase(), deviceName: deviceName() });
  const identity: Identity = { clientId: paired.clientId, publicKey: paired.publicKey, privateKey: paired.privateKey };
  localStorage.setItem(IDENTITY_KEY, JSON.stringify(identity));
  return identity;
}
