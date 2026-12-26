/**
 * Task 7.7 of 004-integrations-sdk-core: the parity of actors for the integrations (design D9, root
 * `CLAUDE.md` "Same path for humans and agents"), as `actor-parity.int.test.ts` of the catalog.
 *
 * The matrix calls the router in process, because every machine credential is a `member` today (002
 * Q28): no machine can have the role of administrator over HTTP. The last block has the real tokens.
 * A machine has no session, so it cannot connect GitHub, whatever its role.
 */
// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  openIntegrationWorld,
  type Caller,
  type Integrations,
  type IntegrationWorld,
} from '../../../packages/integrations/src/service/__fixtures__/integration-world.js';
import { randomUUID } from 'node:crypto';

import { createRouterClient } from '@orpc/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createIntegrationRouter } from '../../../packages/integrations/src/api/router.js';
import type { IntegrationService } from '../../../packages/integrations/src/service/integrations.js';

type Operations = {
  readonly [Name in keyof Integrations]: (
    input: Parameters<Integrations[Name]>[1],
  ) => ReturnType<Integrations[Name]>;
};
type Kind = 'user' | 'agent' | 'integration';

const MACHINES = ['agent', 'integration'] as const;

let world: IntegrationWorld;

beforeAll(async () => {
  world = await openIntegrationWorld();
  await world.prepare();
}, 60_000);
afterAll(async () => {
  await world.close();
}, 60_000);

/** What the host gives for each kind of actor. Only a person has a session. */
function callerOf(kind: Kind, role: 'admin' | 'member' = 'admin') {
  return {
    tenantId: world.newTenant(),
    actor: { type: kind, id: `${kind}-${randomUUID()}` },
    principal: { roles: [role] },
    ...(kind === 'user' ? { sessionId: `s-${randomUUID()}` } : {}),
  };
}

function operationsAs(caller: object): Operations {
  const router = createIntegrationRouter({
    integrations: world.service() as unknown as IntegrationService,
  });
  const client = createRouterClient(router, { context: { ...caller } });
  return client.integrations as unknown as Operations;
}

/** The answer or the error of a call, without the ids and the times of its tenant. */
async function resultOf(call: Promise<unknown>): Promise<unknown> {
  const result = await call.then(
    (value) => ({ value }),
    (error: unknown) => {
      const { code, status, message, data } = error as Record<string, unknown>;
      return { code, status, message, data };
    },
  );
  return JSON.parse(
    JSON.stringify(result)
      .replaceAll(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '<id>')
      .replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>'),
  ) as unknown;
}

/** The same calls, in the same state, for an actor in its own tenant. */
async function resultsFor(kind: Kind, role?: 'member'): Promise<Record<string, unknown>> {
  const caller = callerOf(kind, role);
  const operations = operationsAs(caller);
  const integration = await world.seedIntegration(caller.tenantId);
  await world.seedRun(caller.tenantId, integration, {
    state: 'with_problems',
    problems: [{ kind: 'repository', object: 'r-1', reason: 'locked' }],
  });
  const missing = randomUUID();
  return {
    list: await resultOf(operations.list({})),
    get: await resultOf(operations.get({ integration })),
    getMissing: await resultOf(operations.get({ integration: missing })),
    sync: await resultOf(operations.sync({ integration })),
    syncAgain: await resultOf(operations.sync({ integration })),
    acceptDeletions: await resultOf(operations.acceptDeletions({ integration })),
    syncMissing: await resultOf(operations.sync({ integration: missing })),
    listRuns: await resultOf(operations.listRuns({ integration })),
    listRunsBadPage: await resultOf(operations.listRuns({ integration, pageSize: 0 })),
    listRunsMissing: await resultOf(operations.listRuns({ integration: missing })),
    requestedBy: (await world.storedRuns(caller.tenantId))
      .filter((run) => run['state'] === 'queued')
      .map((run) => run['requested_by_type'] === kind),
  };
}

describe('every actor gets the same results (task 7.7)', () => {
  it.each(MACHINES)(
    '%s as an administrator: list, get, sync, acceptDeletions and listRuns',
    async (kind) => {
      const person = await resultsFor('user');
      expect(person).toMatchObject({
        list: { value: { items: [{ kind: 'github' }] } },
        get: { value: { state: 'active' } },
        getMissing: { code: 'CATALOG_NOT_FOUND', status: 404 },
        sync: { value: { state: 'queued', acceptDeletions: false } },
        acceptDeletions: { value: { state: 'queued', acceptDeletions: true } },
        listRuns: { value: { items: [{ state: 'queued' }, { state: 'with_problems' }] } },
        listRunsBadPage: { code: 'CATALOG_VALIDATION_FAILED' },
        requestedBy: [true],
      });
      expect(await resultsFor(kind)).toEqual(person);
    },
  );

  it.each(MACHINES)('%s as a member: the same refusals', async (kind) => {
    const person = await resultsFor('user', 'member');
    const forbidden = { code: 'AUTH_FORBIDDEN' };
    expect(person).toMatchObject({
      list: forbidden,
      get: forbidden,
      getMissing: forbidden,
      sync: forbidden,
      acceptDeletions: forbidden,
      listRuns: forbidden,
      requestedBy: [],
    });
    expect(await resultsFor(kind, 'member')).toEqual(person);
  });

  it.each(MACHINES)('%s cannot connect GitHub: it has no session', async (kind) => {
    const machine = callerOf(kind);
    const operations = operationsAs(machine);
    const back = { state: 'no-state', code: 'no-code', installationId: '1' };
    // The `state` of a person of the same tenant does not help it either.
    const person: Caller = { ...machine, actor: { type: 'user', id: 'u-1' }, sessionId: 's-1' };
    const { state } = await world.authorize(person, world.organization());
    world.stub.clearRequests();

    const refused = { code: 'INTEGRATION_CONNECTION_REFUSED', status: 403 };
    expect(await resultOf(operations.startConnection({}))).toMatchObject(refused);
    expect(await resultOf(operations.finishConnection(back))).toMatchObject(refused);
    expect(await resultOf(operations.finishConnection({ ...back, state }))).toMatchObject(refused);
    expect(world.stub.requests).toEqual([]);
    expect(await world.storedIntegrations(machine.tenantId)).toEqual([]);
  });
});
