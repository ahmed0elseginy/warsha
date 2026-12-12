import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';

/** Why a request may not leave the agent's browser, or null when it may. */
export type HostCheck = (url: URL) => Promise<string | null>;

type Kind = 'loopback' | 'private' | 'link-local' | 'public';

function v4(address: string): Kind {
  const [a = 0, b = 0] = address.split('.').map(Number);
  if (a === 127 || a === 0) return 'loopback';
  if (a === 169 && b === 254) return 'link-local';
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return 'private';
  return 'public';
}

/** What kind of network an address belongs to. */
export function kindOf(raw: string): Kind {
  const address = raw.toLowerCase().replace(/^\[|\]$/g, '');
  if (isIP(address) === 4) return v4(address);
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address)?.[1];
  if (mapped) return v4(mapped);
  if (address === '::1' || address === '::') return 'loopback';
  if (/^fe[89ab]/.test(address)) return 'link-local';
  if (/^f[cd]/.test(address)) return 'private';
  return 'public';
}

const ownAddresses = (): Set<string> =>
  new Set(
    Object.values(networkInterfaces())
      .flat()
      .filter((entry) => entry !== undefined)
      .map((entry) => entry.address.toLowerCase()),
  );

/**
 * What the agent browser may reach. It runs outside the agent's sandbox and its tools need
 * no approval, so it must not become a way around asking: the open internet, and on this
 * computer only the projects' own dev servers. Never a debugger, a database, the node's own
 * ports or anything else listening here, and never another device on the local network or a
 * cloud's metadata address.
 */
export function webGuard(devPorts: () => Promise<ReadonlySet<number>>, resolve: (host: string) => Promise<string[]> = async (host) => (await lookup(host, { all: true })).map((a) => a.address)): HostCheck {
  let ports: { at: number; set: Promise<ReadonlySet<number>> } | null = null;
  const currentPorts = () => {
    if (!ports || Date.now() - ports.at > 3000) ports = { at: Date.now(), set: devPorts().catch(() => new Set<number>()) };
    return ports.set;
  };
  return async (url) => {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    let addresses: string[];
    if (isIP(host)) addresses = [host];
    else if (host === 'localhost' || host.endsWith('.localhost')) addresses = ['127.0.0.1'];
    else {
      try {
        addresses = await resolve(host);
      } catch {
        // A name that does not resolve reaches nothing; the browser says so itself.
        return null;
      }
    }
    const own = ownAddresses();
    const kinds = addresses.map((a) => (own.has(a.toLowerCase()) ? 'loopback' : kindOf(a)));
    if (kinds.includes('link-local')) return `${url.host} is a link-local address, which the agent browser never opens.`;
    if (kinds.includes('private')) return `${url.host} is on a private network, which the agent browser never opens.`;
    if (kinds.includes('loopback')) {
      const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
      if (!(await currentPorts()).has(port)) return `On this computer the agent browser opens only your projects' dev servers, and port ${port} is not one.`;
    }
    return null;
  };
}
