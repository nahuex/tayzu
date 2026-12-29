import { randomUUID } from 'node:crypto';
import { createServer, type AddressInfo, type Socket } from 'node:net';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createCerbosClient, type CerbosClient } from './client.js';
import * as packageIndex from './index.js';

/**
 * Task 7.1 Verify: the client connects to the CI Cerbos container and a
 * trivial CheckResources call round-trips. Needs a running Cerbos PDP
 * (compose.yaml's `cerbos` service, scripts/dev/start-cerbos.sh, or CI's).
 * The address is passed explicitly: library code never hardcodes it.
 * With no policies loaded, Cerbos default-denies, so the test asserts the
 * round-trip (a decision came back for this resource and action), and that
 * the decision is a deny, never an allow.
 */
const grpcPort = process.env['TAYZU_CERBOS_GRPC_PORT'] ?? '3593';
const address = `localhost:${grpcPort}`;

describe('@tayzu/authz Cerbos client', () => {
  it('connects to Cerbos and a trivial CheckResources call round-trips', async () => {
    const client = createCerbosClient({ address, tls: false });
    const tenantId = randomUUID();
    const resourceId = randomUUID();

    const response = await client.checkResources({
      principal: {
        id: randomUUID(),
        roles: ['member'],
        attr: { tenantId },
      },
      resources: [
        {
          resource: {
            kind: 'catalog_entity',
            id: resourceId,
            attr: { tenantId },
          },
          actions: ['read'],
        },
      ],
    });

    expect(response.results).toHaveLength(1);
    const [result] = response.results;
    expect(result?.resource.kind).toBe('catalog_entity');
    expect(result?.resource.id).toBe(resourceId);
    // Round-trip: a decision for the requested action came back. No policies
    // are deployed for this call, so the strict default is deny.
    expect(result?.actions).toHaveProperty('read');
    // `actions` holds Effect values, so the documented isAllowed() is used.
    // It returns false for a deny and undefined for an unrequested action,
    // so toBe(false) is a strict deny assertion.
    expect(result?.isAllowed('read')).toBe(false);
  });
});

/** Task 6.3 of 014: a Cerbos that does not answer never holds a request, nor the locks of its write. */
describe('a server that accepts the connection and never answers (014 task 6.3)', () => {
  const sockets = new Set<Socket>();
  const silent = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.resume();
  });
  const clients: CerbosClient[] = [];
  let silentAddress: string;

  beforeAll(async () => {
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    silentAddress = `127.0.0.1:${String((silent.address() as AddressInfo).port)}`;
  });

  afterAll(async () => {
    for (const client of clients) client.close();
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => silent.close(resolve));
  });

  function clientOf(options: { readonly timeoutMs?: number } = {}): CerbosClient {
    const client = createCerbosClient({ address: silentAddress, tls: false, ...options });
    clients.push(client);
    return client;
  }

  const principal = { id: 'p-1', roles: ['member'] };
  const resource = { kind: 'catalog_entity', id: 'e-1' };
  type Options = Parameters<CerbosClient['checkResources']>[1];
  type Call = (client: CerbosClient, options?: Options) => Promise<unknown>;
  const checkResources: Call = (client, options) =>
    client.checkResources({ principal, resources: [{ resource, actions: ['view'] }] }, options);
  const CALLS: readonly (readonly [string, Call])[] = [
    ['checkResources', checkResources],
    [
      'checkResource',
      (client, options) =>
        client.checkResource({ principal, resource, actions: ['view'] }, options),
    ],
    [
      'isAllowed',
      (client, options) => client.isAllowed({ principal, resource, action: 'view' }, options),
    ],
    [
      'planResources',
      (client, options) =>
        client.planResources(
          { principal, resource: { kind: 'catalog_entity' }, action: 'view' },
          options,
        ),
    ],
  ];

  /** What happened to `call` in `limitMs`. */
  async function endOf(call: Promise<unknown>, limitMs: number): Promise<string> {
    let timer: NodeJS.Timeout | undefined;
    const waiting = new Promise<string>((resolve) => {
      timer = setTimeout(resolve, limitMs, 'still waiting');
    });
    const ended = call.then(
      () => 'answered',
      () => 'rejected',
    );
    return Promise.race([ended, waiting]).finally(() => {
      clearTimeout(timer);
    });
  }

  it.each(CALLS)('%s is rejected after `timeoutMs`', async (_name, run) => {
    expect(await endOf(run(clientOf({ timeoutMs: 200 })), 1500)).toBe('rejected');
  });

  it.each(CALLS)('%s: the signal of the caller still works', async (_name, run) => {
    const signal = AbortSignal.timeout(100);
    expect(await endOf(run(clientOf({ timeoutMs: 60_000 }), { signal }), 1500)).toBe('rejected');
  });

  it.each(CALLS)('%s: a signal of the caller does not take the limit away', async (_name, run) => {
    const { signal } = new AbortController();
    expect(await endOf(run(clientOf({ timeoutMs: 200 }), { signal }), 1500)).toBe('rejected');
  });

  it('CERBOS_TIMEOUT_MS is five seconds', () => {
    expect(packageIndex).toHaveProperty('CERBOS_TIMEOUT_MS', 5000);
  });

  it('without `timeoutMs` the limit is that one', async () => {
    const call = checkResources(clientOf());
    expect(await endOf(call, 3000)).toBe('still waiting');
    expect(await endOf(call, 4000)).toBe('rejected');
  }, 10_000);
});
