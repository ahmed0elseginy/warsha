import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';

/** Where a request of the agent browser may connect: the exact address checked, or why not. */
export type Decision = { ok: true; address: string } | { ok: false; reason: string };
export type Decide = (host: string, port: number) => Promise<Decision>;

export type Kind = 'loopback' | 'private' | 'link-local' | 'never' | 'public';

function v4Kind(b: readonly number[]): Kind {
  const [a = 0, c = 0] = b;
  if (a === 127) return 'loopback';
  if (a === 0) return 'never';
  if (a === 169 && c === 254) return 'link-local';
  if (a === 10 || (a === 172 && c >= 16 && c <= 31) || (a === 192 && c === 168) || (a === 100 && c >= 64 && c <= 127)) return 'private';
  // Multicast, reserved, broadcast, and the benchmarking and documentation ranges.
  if (a >= 224 || (a === 198 && (c === 18 || c === 19)) || (a === 192 && c === 0)) return 'never';
  return 'public';
}

/** The sixteen bytes of an IPv6 address, or null when it is not one. */
function v6Bytes(text: string): number[] | null {
  let address = text;
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(address)?.[1];
  if (tail) {
    const parts = tail.split('.').map(Number);
    if (parts.some((p) => p > 255)) return null;
    address = address.slice(0, -tail.length) + `${((parts[0]! << 8) | parts[1]!).toString(16)}:${((parts[2]! << 8) | parts[3]!).toString(16)}`;
  }
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const front = halves[0] ? halves[0].split(':') : [];
  const back = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - front.length - back.length : 0;
  if (fill < 0 || (halves.length === 1 && front.length !== 8)) return null;
  const groups = [...front, ...Array<string>(fill).fill('0'), ...back];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null;
  return groups.flatMap((g) => {
    const n = parseInt(g, 16);
    return [n >> 8, n & 255];
  });
}

/**
 * What kind of network an address belongs to, read from its bytes. IPv6 forms that carry an
 * IPv4 address (mapped, compatible, NAT64, 6to4) are judged by that IPv4 address. Anything
 * that cannot be read is `never`.
 */
export function kindOf(raw: string): Kind {
  const address = raw.toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (isIP(address) === 4) return v4Kind(address.split('.').map(Number));
  if (isIP(address) !== 6) return 'never';
  const b = v6Bytes(address);
  if (!b) return 'never';
  const zero = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
  if (zero(0, 15) && b[15] === 1) return 'loopback';
  if (zero(0, 16)) return 'never';
  if (zero(0, 10) && b[10] === 0xff && b[11] === 0xff) return v4Kind(b.slice(12));
  if (zero(0, 12)) return v4Kind(b.slice(12));
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) return v4Kind(b.slice(12));
  if (b[0] === 0x20 && b[1] === 0x02) return v4Kind(b.slice(2, 6));
  if (b[0] === 0xff) return 'never';
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0x80) return 'link-local';
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0xc0) return 'private';
  if ((b[0]! & 0xfe) === 0xfc) return 'private';
  // Teredo and the documentation range.
  if (b[0] === 0x20 && b[1] === 0x01 && ((b[2] === 0 && b[3] === 0) || (b[2] === 0x0d && b[3] === 0xb8))) return 'never';
  return 'public';
}

/**
 * One spelling per address, to compare them: dotted IPv4 for IPv4 and for IPv6 forms that
 * carry an IPv4 address (mapped, compatible, NAT64, 6to4), full hex for the rest.
 */
export function canonical(raw: string): string {
  const address = raw.toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (isIP(address) === 4) return address.split('.').map(Number).join('.');
  const b = isIP(address) === 6 ? v6Bytes(address) : null;
  if (!b) return address;
  const zero = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
  const v4 = (bytes: number[]) => bytes.join('.');
  if (zero(0, 10) && b[10] === 0xff && b[11] === 0xff) return v4(b.slice(12));
  if (zero(0, 12) && !(zero(12, 15) && (b[15] === 0 || b[15] === 1))) return v4(b.slice(12));
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && zero(4, 12)) return v4(b.slice(12));
  if (b[0] === 0x20 && b[1] === 0x02) return v4(b.slice(2, 6));
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2) groups.push(((b[i]! << 8) | b[i + 1]!).toString(16));
  return groups.join(':');
}

const ownAddresses = (): Set<string> =>
  new Set(
    Object.values(networkInterfaces())
      .flat()
      .filter((entry) => entry !== undefined)
      .map((entry) => canonical(entry.address)),
  );

/**
 * What the agent browser may reach. It runs outside the agent's sandbox and its tools need
 * no approval, so it must not become a way around asking: the open internet, and on this
 * computer only the projects' own dev servers. Never a debugger, a database, the node's own
 * ports or anything else listening here, never another device on the local network, and
 * never a cloud's metadata address. The name is looked up once here and the connection goes
 * to the very address that was checked, so a name cannot point elsewhere afterwards.
 */
export function hostDecider(
  devPorts: () => Promise<ReadonlySet<number>>,
  resolve: (host: string) => Promise<string[]> = async (host) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address),
  ownList: () => Set<string> = ownAddresses,
): Decide {
  let ports: { at: number; set: Promise<ReadonlySet<number>> } | null = null;
  const currentPorts = () => {
    if (!ports || Date.now() - ports.at > 3000) ports = { at: Date.now(), set: devPorts().catch(() => new Set<number>()) };
    return ports.set;
  };
  return async (rawHost, port) => {
    const host = rawHost.toLowerCase().replace(/^\[|\]$/g, '');
    const shown = host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, reason: `${shown} is not a usable address.` };
    let addresses: string[];
    if (isIP(host)) addresses = [host];
    else if (host === 'localhost' || host.endsWith('.localhost')) addresses = ['127.0.0.1'];
    else {
      try {
        addresses = await resolve(host);
      } catch {
        return { ok: false, reason: `${host} could not be found.` };
      }
    }
    if (addresses.length === 0) return { ok: false, reason: `${host} could not be found.` };
    const own = new Set([...ownList()].map(canonical));
    // This computer's own addresses, however written, count as this computer.
    const kinds = addresses.map((a) => (own.has(canonical(a)) && kindOf(a) !== 'never' ? 'loopback' : kindOf(a)));
    if (kinds.includes('never')) return { ok: false, reason: `${shown} is a reserved address, which the agent browser never opens.` };
    if (kinds.includes('link-local')) return { ok: false, reason: `${shown} is a link-local address, which the agent browser never opens.` };
    if (kinds.includes('private')) return { ok: false, reason: `${shown} is on a private network, which the agent browser never opens.` };
    if (kinds.includes('loopback') && !(await currentPorts()).has(port)) {
      return { ok: false, reason: `On this computer the agent browser opens only your projects' dev servers, and port ${port} is not one.` };
    }
    return { ok: true, address: addresses.find((a) => isIP(a) === 4) ?? addresses[0]! };
  };
}
