/**
 * Integration test for task 2.6 of 006-workflow-engine-core (design D2, "Where it lives"): the
 * write of a reserved entity inside a transaction that is already open, as `@tayzu/catalog/pipeline`
 * exports it, against the real database and the real Cerbos.
 */
import type { CerbosClient } from '@tayzu/authz';
import { runMigrations, withTenantTransaction } from '@tayzu/db';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Import order is load-bearing: the harness registers before `./pipeline.js` makes its tracer.
import { registration, type TelemetryTestHarness } from './__fixtures__/registered-harness.js';
import { ADMIN_PRINCIPAL, authz } from './__fixtures__/authz-test-helpers.js';
import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  randomTenantId,
} from './__fixtures__/blueprint-test-helpers.js';
import { blueprintInput, ctx, entityInput } from './__fixtures__/entity-a-test-helpers.js';
import {
  countChangeEventsForTenant,
  selectChangeEventActors,
} from './__fixtures__/entity-b-test-helpers.js';
import { finishedLogRecords, onlySpan } from './__fixtures__/telemetry-assertions.js';
import type { CatalogContext } from '../domain/context.js';
import { isCatalogError } from '../domain/errors.js';
import {
  defineCatalogOperation,
  deleteReservedEntity,
  PLAN_AUTHORIZED,
  upsertReservedEntity,
} from '../pipeline.js';
import { createBlueprintService } from './blueprints.js';
import { createEntityService } from './entities.js';

const BLUEPRINT = '_workflow';
const IDENTIFIER = 'deploy-service';
const WRITER = { type: 'system', id: 'workflows' };
const AGENT: CatalogContext['actor'] = {
  type: 'agent',
  id: 'agent-1',
  onBehalfOf: { type: 'user', id: 'user-1' },
};
const FULL = {
  blueprint: BLUEPRINT,
  identifier: IDENTIFIER,
  title: 'Deploy a service',
  icon: 'Rocket',
  properties: { summary: 'Deploys and records it' },
  relations: { follows: 'base' },
};

function registeredHarness(): TelemetryTestHarness {
  if ('error' in registration) {
    throw new Error('the telemetry harness did not register', { cause: registration.error });
  }
  return registration.harness;
}

/** What the promise was rejected with. */
async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => expect.unreachable('it was accepted'),
    (error: unknown) => error,
  );
}

describe('a reserved entity inside an open transaction (006 task 2.6)', () => {
  const harness = registeredHarness();
  const pool = connect(databaseUrl()).$client;
  const owner = connectAsOwner(databaseUrl());
  const blueprints = createBlueprintService({ pool, authz });
  const entities = createEntityService({ pool, authz });
  const target = { blueprint: BLUEPRINT, identifier: IDENTIFIER };

  beforeAll(async () => {
    await runMigrations(owner.$client);
  });

  beforeEach(async () => {
    await harness.reset();
  });

  afterAll(async () => {
    await endQuietly(pool);
    await endQuietly(owner.$client);
  });

  const inTransaction = <T>(caller: CatalogContext, run: (client: PoolClient) => Promise<T>) =>
    withTenantTransaction(pool, caller, run);
  const upsert = (
    caller: CatalogContext,
    entity: Parameters<typeof upsertReservedEntity>[0]['entity'],
  ) => inTransaction(caller, (client) => upsertReservedEntity({ client, ctx: caller, entity }));
  const remove = (caller: CatalogContext, blueprint = BLUEPRINT) =>
    inTransaction(caller, (client) =>
      deleteReservedEntity({ client, ctx: caller, authz, blueprint, identifier: IDENTIFIER }),
    );
  const stored = (caller: CatalogContext) => entities.get(ctx(caller.tenantId), target);
  const events = (caller: CatalogContext) =>
    selectChangeEventActors(owner, caller.tenantId, IDENTIFIER);

  /** A tenant with `_workflow`, its entity `base`, and `service`, which can point to a workflow. */
  async function newTenant(): Promise<CatalogContext> {
    const tenantId = randomTenantId();
    const system = ctx(tenantId, { type: 'system', id: 'seed' });
    await blueprints.create(
      system,
      blueprintInput(BLUEPRINT, {
        schema: {
          properties: { summary: { type: 'string', title: { en: 'Summary' } } },
          required: [],
        },
        relations: { follows: { title: { en: 'Follows' }, target: BLUEPRINT } },
      }),
    );
    await entities.create(system, entityInput(BLUEPRINT, 'base'));
    await blueprints.create(
      ctx(tenantId),
      blueprintInput('service', {
        relations: { deployedBy: { title: { en: 'Deployed by' }, target: BLUEPRINT } },
      }),
    );
    await harness.reset();
    return ctx(tenantId, AGENT);
  }

  it.each([
    { mutation: 'created', span: 'catalog.entity.upsert', version: 1 },
    { mutation: 'deleted', span: 'catalog.entity.delete', version: 1 },
  ])(
    'is $mutation by the system for the caller, in $span, audited after the commit',
    async (each) => {
      const caller = await newTenant();
      if (each.mutation === 'deleted') await upsert(caller, FULL);
      await harness.reset();
      const auditLogs = async () => {
        await harness.forceFlush();
        return finishedLogRecords(harness.logExporter, 'catalog.audit.mutation');
      };
      let beforeCommit: number | undefined;
      const operation = defineCatalogOperation<undefined, string>({
        name: 'reserved_entity_test',
        spanPrefix: 'workflows',
        pool,
        // The operation around is what is authorized: a check of the entity would fail.
        authz: {
          checkResources: () => Promise.reject(new Error('the entity was checked')),
        } as unknown as CerbosClient,
        authorization: PLAN_AUTHORIZED,
        handler: async (params) => {
          const { audit } =
            each.mutation === 'created'
              ? await upsertReservedEntity({ client: params.client, ctx: params.ctx, entity: FULL })
              : await deleteReservedEntity({
                  client: params.client,
                  ctx: params.ctx,
                  authz,
                  ...target,
                });
          expect(audit).toEqual({
            mutation: each.mutation,
            resourceKind: 'entity',
            blueprintIdentifier: BLUEPRINT,
            resourceIdentifier: IDENTIFIER,
            version: each.version,
            changeEventSeq: expect.any(BigInt) as unknown,
          });
          beforeCommit = (await auditLogs()).length;
          return { output: 'done', ...(audit && { audit }) };
        },
      });

      expect(await operation(caller, undefined)).toBe('done');

      expect(beforeCommit).toBe(0);
      expect((await auditLogs()).map(({ attributes }) => attributes)).toMatchObject([
        {
          'tayzu.catalog.mutation': each.mutation,
          'tayzu.catalog.blueprint.identifier': BLUEPRINT,
          'tayzu.catalog.resource.identifier': IDENTIFIER,
        },
      ]);
      const around = onlySpan(harness.spanExporter, 'workflows.reserved_entity_test');
      const child = onlySpan(harness.spanExporter, each.span);
      expect(child.parentSpanContext?.spanId).toBe(around.spanContext().spanId);

      expect((await events(caller)).at(-1)).toMatchObject({
        action: each.mutation,
        version: each.version,
        actor_type: WRITER.type,
        actor_id: WRITER.id,
        on_behalf_of_type: AGENT.type,
        on_behalf_of_id: AGENT.id,
      });
      if (each.mutation === 'created') {
        expect(await stored(caller)).toMatchObject({
          title: FULL.title,
          icon: FULL.icon,
          spec: { properties: FULL.properties, relations: FULL.relations },
          createdBy: WRITER,
          updatedBy: WRITER,
        });
      } else {
        expect(await rejectionOf(stored(caller))).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
      }
    },
  );

  it('an upsert replaces the whole spec, and the same one again changes nothing', async () => {
    const caller = await newTenant();
    const bare = { ...target, title: 'Renamed' };
    await upsert(caller, FULL);

    expect((await upsert(caller, bare)).audit).toMatchObject({ mutation: 'updated', version: 2 });
    expect((await upsert(caller, bare)).audit).toBeUndefined();

    const { title, version, spec } = await stored(caller);
    expect({ title, version, spec }).toEqual({
      title: 'Renamed',
      version: 2,
      spec: { properties: {}, relations: {} },
    });
    expect((await events(caller)).map(({ action }) => action)).toEqual(['created', 'updated']);
  });

  it.each([
    { name: 'a value of another type', wrong: { properties: { summary: 7 } } },
    { name: 'a property that the blueprint does not have', wrong: { properties: { other: 'x' } } },
    { name: 'an unsafe key', wrong: { properties: JSON.parse('{"__proto__":{}}') as object } },
  ])('is validated as any other: $name', async ({ wrong }) => {
    const caller = await newTenant();
    const entity = { ...FULL, ...wrong } as typeof FULL;

    expect(await rejectionOf(upsert(caller, entity))).toMatchObject({
      code: 'CATALOG_VALIDATION_FAILED',
    });
    expect(await events(caller)).toEqual([]);
  });

  it('a rollback leaves neither the entity nor its change event', async () => {
    const caller = await newTenant();
    const failure = new Error('the rest of the transaction failed');
    const failAfter = (write: (client: PoolClient) => Promise<unknown>) =>
      inTransaction(caller, async (client) => {
        await write(client);
        throw failure;
      });

    const created = failAfter((client) =>
      upsertReservedEntity({ client, ctx: caller, entity: FULL }),
    );
    expect(await rejectionOf(created)).toBe(failure);
    expect(await rejectionOf(stored(caller))).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
    expect(await events(caller)).toEqual([]);

    await upsert(caller, FULL);
    const before = await stored(caller);
    const deleted = failAfter((client) =>
      deleteReservedEntity({ client, ctx: caller, authz, ...target }),
    );
    expect(await rejectionOf(deleted)).toBe(failure);
    expect(await stored(caller)).toEqual(before);
    expect(await events(caller)).toHaveLength(1);
  });

  it.each([
    { name: 'can see', principal: ADMIN_PRINCIPAL, details: { referrers: ['api'] } },
    {
      name: 'cannot see',
      principal: { roles: ['workflow'] },
      details: { referrers: [], notVisible: 1 },
    },
  ])('one that an entity the caller $name points to is not deleted', async (each) => {
    const caller = await newTenant();
    await upsert(caller, FULL);
    await entities.create(
      ctx(caller.tenantId),
      entityInput('service', 'api', {
        spec: { properties: {}, relations: { deployedBy: IDENTIFIER } },
      }),
    );

    const error = await rejectionOf(remove({ ...caller, principal: each.principal }));

    expect(error).toMatchObject({ code: 'CATALOG_REFERENCE_VIOLATION' });
    expect((error as { details?: unknown }).details).toEqual(each.details);
    expect(await stored(caller)).toMatchObject(target);
  });

  it('one of another tenant is not found, as one that does not exist', async () => {
    const [caller, other] = [await newTenant(), await newTenant()];
    await upsert(other, FULL);

    expect(await rejectionOf(remove(caller))).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
    expect(await stored(other)).toMatchObject(target);
  });

  it('any other blueprint is a mistake of the program, and nothing is written', async () => {
    const caller = await newTenant();
    await entities.create(ctx(caller.tenantId), entityInput('service', IDENTIFIER));
    const before = await countChangeEventsForTenant(owner, caller.tenantId);

    for (const write of [
      () => upsert(caller, { blueprint: 'service', identifier: IDENTIFIER, title: 'Changed' }),
      () => remove(caller, 'service'),
    ]) {
      const error = await rejectionOf(write());
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(TypeError);
      expect(isCatalogError(error)).toBe(false);
    }

    expect(await countChangeEventsForTenant(owner, caller.tenantId)).toBe(before);
  });
});
