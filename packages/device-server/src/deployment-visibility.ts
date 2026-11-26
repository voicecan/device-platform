import { BlockList, isIP } from 'node:net';

/**
 * How far the configured public base URL actually reaches. Clients that run in
 * a vendor cloud can only call a server that is reachable from the internet, so
 * the admin page needs this before it offers them a configuration.
 */
export type DeploymentReach = 'local' | 'intranet' | 'public';

const loopbackHosts = new Set(['localhost', '127.0.0.1', '::1']);

const privateAddresses = new BlockList();
for (const [network, prefix, family] of [
  ['10.0.0.0', 8, 'ipv4'], ['100.64.0.0', 10, 'ipv4'], ['127.0.0.0', 8, 'ipv4'], ['169.254.0.0', 16, 'ipv4'],
  ['172.16.0.0', 12, 'ipv4'], ['192.168.0.0', 16, 'ipv4'], ['::1', 128, 'ipv6'], ['fc00::', 7, 'ipv6'],
  ['fe80::', 10, 'ipv6'],
] as const) privateAddresses.addSubnet(network, prefix, family);

function bareHostname(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

/** Loopback, private, link-local or unique-local: not reachable from the internet. */
export function classifyDeployment(baseUrl: string, profile: string): { reach: DeploymentReach; host: string; secure: boolean } {
  let parsed: URL;
  // An unreadable base URL must never be mistaken for a public deployment.
  try { parsed = new URL(baseUrl); } catch { return { reach: 'intranet', host: '', secure: false }; }
  const host = bareHostname(parsed.hostname).toLowerCase().replace(/\.$/, '');
  const secure = parsed.protocol === 'https:';
  const family = isIP(host);
  if (loopbackHosts.has(host)) return { reach: 'local', host, secure };
  if (family !== 0 && privateAddresses.check(host, family === 4 ? 'ipv4' : 'ipv6')) return { reach: 'intranet', host, secure };
  // A hostname behind plain HTTP is an intranet deployment by definition: the
  // platform refuses to serve a public address without TLS.
  if (!secure) return { reach: 'intranet', host, secure };
  return { reach: 'public', host, secure };
}
