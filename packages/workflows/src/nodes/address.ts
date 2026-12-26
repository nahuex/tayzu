/** Where a webhook can go (006 design D9): only public addresses, that a tenant cannot choose later. */
import { BlockList, isIP } from 'node:net';

type Family = 'ipv4' | 'ipv6';

/** The registries of IANA of special addresses, multicast, and one of Azure in a public range. */
const NOT_PUBLIC: readonly (readonly [network: string, prefix: number])[] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.31.196.0', 24],
  ['192.52.193.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['192.175.48.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
  // The platform of Azure: it gives DNS and the state of the machine.
  ['168.63.129.16', 32],
  ['2001::', 23],
  ['2001:db8::', 32],
  // An IPv4 inside.
  ['2002::', 16],
  ['2620:4f:8000::', 48],
  ['3fff::', 20],
];

const familyOf = (address: string): Family => (isIP(address) === 6 ? 'ipv6' : 'ipv4');

const notPublic = new BlockList();
for (const [network, prefix] of NOT_PUBLIC) {
  notPublic.addSubnet(network, prefix, familyOf(network));
}
/** All that is assigned to the public network. The rest has the forms of an IPv4 inside an IPv6. */
const publicIpv6 = new BlockList();
publicIpv6.addSubnet('2000::', 3, 'ipv6');

export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 0) return false;
  const family = familyOf(address);
  if (family === 'ipv6' && !publicIpv6.check(address, family)) return false;
  return !notPublic.check(address, family);
}

/** It never says which address, or for which host. */
export class AddressRefusedError extends Error {
  constructor() {
    super('The host of the webhook has an address that is not allowed');
    this.name = 'AddressRefusedError';
  }
}

export interface PublicAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export type Lookup = (
  host: string,
) => Promise<readonly { readonly address: string; readonly family: number }[]>;

/**
 * The address to connect to, checked. The connection must use this one: asking for the name again
 * could give another.
 */
export async function resolvePublic(host: string, lookup: Lookup): Promise<PublicAddress> {
  const literal = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  const found = isIP(literal) === 0 ? await lookup(host) : [{ address: literal }];
  const [first] = found;
  if (first === undefined || !found.every(({ address }) => isPublicAddress(address))) {
    throw new AddressRefusedError();
  }
  return { address: first.address, family: isIP(first.address) === 6 ? 6 : 4 };
}
