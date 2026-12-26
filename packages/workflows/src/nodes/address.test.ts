/**
 * Unit tests for the pure part of task 6.3 of openspec/changes/archive/2026-12-26-006-workflow-engine-core (design D9):
 * "A private address" for each range, and "A name that changes its address".
 */
import { describe, expect, it, vi } from 'vitest';

import { AddressRefusedError, isPublicAddress, resolvePublic, type Lookup } from './address.js';

const PUBLIC = '93.184.215.14';
const PUBLIC_6 = '2606:4700::1111';
const REST = 'ffff:ffff:ffff:ffff:ffff';

/** The first and last address of each range, and its neighbors when they are public. */
const RANGES: readonly [range: string, first: string, last: string, ...neighbors: string[]][] = [
  ['0.0.0.0/8', '0.0.0.0', '0.255.255.255', '1.0.0.0'],
  ['10.0.0.0/8', '10.0.0.0', '10.255.255.255', '9.255.255.255', '11.0.0.0'],
  ['100.64.0.0/10', '100.64.0.0', '100.127.255.255', '100.63.255.255', '100.128.0.0'],
  ['127.0.0.0/8', '127.0.0.0', '127.255.255.255', '126.255.255.255', '128.0.0.0'],
  ['168.63.129.16', '168.63.129.16', '168.63.129.16', '168.63.129.15', '168.63.129.17'],
  ['169.254.0.0/16', '169.254.0.0', '169.254.255.255', '169.253.255.255', '169.255.0.0'],
  ['172.16.0.0/12', '172.16.0.0', '172.31.255.255', '172.15.255.255', '172.32.0.0'],
  ['192.0.0.0/24', '192.0.0.0', '192.0.0.255', '191.255.255.255', '192.0.1.0'],
  ['192.0.2.0/24', '192.0.2.0', '192.0.2.255', '192.0.1.255', '192.0.3.0'],
  ['192.31.196.0/24', '192.31.196.0', '192.31.196.255', '192.31.195.255', '192.31.197.0'],
  ['192.52.193.0/24', '192.52.193.0', '192.52.193.255', '192.52.192.255', '192.52.194.0'],
  ['192.88.99.0/24', '192.88.99.0', '192.88.99.255', '192.88.98.255', '192.88.100.0'],
  ['192.168.0.0/16', '192.168.0.0', '192.168.255.255', '192.167.255.255', '192.169.0.0'],
  ['192.175.48.0/24', '192.175.48.0', '192.175.48.255', '192.175.47.255', '192.175.49.0'],
  ['198.18.0.0/15', '198.18.0.0', '198.19.255.255', '198.17.255.255', '198.20.0.0'],
  ['198.51.100.0/24', '198.51.100.0', '198.51.100.255', '198.51.99.255', '198.51.101.0'],
  ['203.0.113.0/24', '203.0.113.0', '203.0.113.255', '203.0.112.255', '203.0.114.0'],
  ['224.0.0.0/4', '224.0.0.0', '239.255.255.255', '223.255.255.255'],
  ['240.0.0.0/4', '240.0.0.0', '255.255.255.255'],
  ['before 2000::/3', '::', `1fff:ffff:ffff:${REST}`, '2000::'],
  ['after 2000::/3', '4000::', `ffff:ffff:ffff:${REST}`, `3fff:ffff:ffff:${REST}`],
  ['2001::/23', '2001::', `2001:1ff:ffff:${REST}`, `2000:ffff:ffff:${REST}`, '2001:200::'],
  ['2001:db8::/32', '2001:db8::', `2001:db8:ffff:${REST}`, `2001:db7:ffff:${REST}`, '2001:db9::'],
  ['2002::/16', '2002::', `2002:ffff:ffff:${REST}`, `2001:ffff:ffff:${REST}`, '2003::'],
  ['3fff::/20', '3fff::', `3fff:fff:ffff:${REST}`, `3ffe:ffff:ffff:${REST}`, '3fff:1000::'],
  [
    '2620:4f:8000::/48',
    '2620:4f:8000::',
    `2620:4f:8000:${REST}`,
    `2620:4f:7fff:${REST}`,
    '2620:4f:8001::',
  ],
  // The forms of an IPv4 inside an IPv6. What is next to them is not public either.
  ['::/96', '::', '::255.255.255.255'],
  ['::ffff:0:0/96', '::ffff:0:0', '::ffff:255.255.255.255'],
  ['64:ff9b::/96', '64:ff9b::', '64:ff9b::255.255.255.255'],
  ['64:ff9b:1::/48', '64:ff9b:1::', `64:ff9b:1:${REST}`],
];

describe('A private address', () => {
  it.each(RANGES)('%s', (_range, first, last, ...neighbors) => {
    expect([first, last].filter(isPublicAddress)).toEqual([]);
    expect(neighbors.filter((address) => !isPublicAddress(address))).toEqual([]);
  });

  it.each([
    ['loopback', '::1'],
    ['unique local', 'fd00::1'],
    ['link-local', 'fe80::1'],
    ['link-local with a zone', 'fe80::1%eth0'],
    ['multicast', 'ff02::1'],
    ['a public IPv4, mapped', `::ffff:${PUBLIC}`],
    ['a public IPv4, mapped, in hexadecimal', '::FFFF:5DB8:D70E'],
    ['a private IPv4, mapped, with every group', '0:0:0:0:0:ffff:0a00:0001'],
    ['a public IPv4, compatible', `::${PUBLIC}`],
    ['a public IPv4, translated', `64:ff9b::${PUBLIC}`],
    ['documentation, in capitals and with zeros', '2001:0DB8:0000:0000:0000:0000:0000:0001'],
  ])('%s: %s', (_what, address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([PUBLIC, PUBLIC_6, '2606:4700:0000:0000:0000:0000:0000:1111', '2A00:1450::8.8.8.8'])(
    'accepts %s',
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );

  it.each([
    '',
    'example.com',
    '8.8.8',
    '8.8.8.8.8',
    '8.8.8.256',
    '8.8.8.8/32',
    ' 8.8.8.8',
    '8.8.8.8\n',
    '010.8.8.8',
    '0x8.8.8.8',
    '134744072',
    '[2606:4700::1111]',
    '2606:4700::1::1',
    '2606:4700::11111',
  ])('refuses %j, which is not an address', (text) => {
    expect(isPublicAddress(text)).toBe(false);
  });
});

const entry = (address: string) => ({ address, family: address.includes(':') ? 6 : 4 });
const answers = (...addresses: readonly string[]) =>
  vi.fn<Lookup>(() => Promise.resolve(addresses.map(entry)));

async function refusal(host: string, lookup: Lookup): Promise<Error> {
  const error: unknown = await resolvePublic(host, lookup).catch((thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(AddressRefusedError);
  return error as Error;
}

describe('resolvePublic', () => {
  it('A name that changes its address: it is asked once, and the public one is used', async () => {
    const lookup = answers('10.0.0.1').mockResolvedValueOnce([entry(PUBLIC)]);
    expect(await resolvePublic('hooks.example.com', lookup)).toEqual({
      address: PUBLIC,
      family: 4,
    });
    expect(lookup.mock.calls).toEqual([['hooks.example.com']]);
  });

  it('gives the first of several public addresses', async () => {
    const lookup = answers(PUBLIC_6, PUBLIC);
    expect(await resolvePublic('hooks.example.com', lookup)).toEqual({
      address: PUBLIC_6,
      family: 6,
    });
  });

  it.each<[string, readonly string[]]>([
    ['no address', []],
    ['a private one', ['10.1.2.3']],
    ['a private one after a public one', [PUBLIC, '10.1.2.3']],
    ['a private one before a public one', ['fd00::12', PUBLIC]],
    ['the platform of Azure', ['168.63.129.16']],
    ['something that is not an address', ['nothing']],
  ])('refuses a name with %s', async (_what, addresses) => {
    const lookup = answers(...addresses);
    const { message } = await refusal('hooks.example.com', lookup);
    for (const address of addresses) expect(message).not.toContain(address);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it.each([
    [PUBLIC, PUBLIC, 4],
    [`[${PUBLIC_6}]`, PUBLIC_6, 6],
  ])('accepts the address %s without asking', async (host, address, family) => {
    const lookup = answers(PUBLIC);
    expect(await resolvePublic(host, lookup)).toEqual({ address, family });
    expect(lookup).not.toHaveBeenCalled();
  });

  it.each(['127.0.0.1', '168.63.129.16', '[::1]', '[::ffff:7f00:1]', '[fd00::12]'])(
    'refuses the address %s without asking',
    async (host) => {
      const lookup = answers(PUBLIC);
      const { message } = await refusal(host, lookup);
      expect(message).not.toContain(host.replace(/[[\]]/g, ''));
      expect(lookup).not.toHaveBeenCalled();
    },
  );

  it('lets an error of the lookup pass', async () => {
    const error = new Error('ENOTFOUND');
    await expect(resolvePublic('hooks.example.com', () => Promise.reject(error))).rejects.toBe(
      error,
    );
  });
});
