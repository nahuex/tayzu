/**
 * What the operations on teams tell telemetry (053 tasks 7.3 and 7.4; design, Observability
 * contract; spec teams-and-membership, "Changes of access are verified and recorded"), against
 * a real PostgreSQL and the real Cerbos.
 *
 * That each span and each metric value exists is in `./otel-smoke-check.int.test.ts`. The error
 * bodies of the API are in `apps/api/src/teams.http.int.test.ts`.
 */
// First, so that the instruments of the catalog are created after the registration.
import {
  registration,
  type TelemetryTestHarness,
} from '../service/__fixtures__/registered-harness.js';

import { randomUUID } from 'node:crypto';

import { runMigrations } from '@tayzu/db';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { defaultCatalogLimits } from '../domain/limits.js';
import { authz } from '../service/__fixtures__/authz-test-helpers.js';
import {
  blueprintRowId,
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
} from '../service/__fixtures__/blueprint-test-helpers.js';
import { entityRowId } from '../service/__fixtures__/entity-b-test-helpers.js';
import { blueprintInput } from '../service/__fixtures__/entity-a-test-helpers.js';
import {
  answer,
  caller,
  system,
  teamSeeds,
  type CallerContext,
} from '../service/__fixtures__/team-test-helpers.js';
import { finishedLogRecords, finishedSpans } from '../service/__fixtures__/telemetry-assertions.js';
import { createBlueprintService } from '../service/blueprints.js';
import { createTeamService } from '../service/teams.js';

const MEMBERSHIP_CHANGED = 'catalog.security.team_membership_changed';
const TEAM_DELETED = 'catalog.security.team_deleted';
const TEAM_IDENTIFIER = 'tayzu.catalog.team.identifier';

const TEAM_SPANS = [
  'catalog.team.create',
  'catalog.team.update',
  'catalog.team.delete',
  'catalog.team.member.add',
  'catalog.team.member.remove',
];

/** The largest version: the next one is out of range, which no operation maps. */
const MAX_VERSION = 2_147_483_647;

/** The real pool, with `hook` awaited before each query of its clients. */
function watchedPool(
  pool: Pool,
  hook: (client: PoolClient, query: unknown) => Promise<void> | void,
): Pool {
  const watched = (client: PoolClient): PoolClient =>
    new Proxy(client, {
      get(target, prop) {
        const value: unknown = Reflect.get(target, prop, target);
        if (typeof value !== 'function') return value;
        const method = value as (...args: unknown[]) => unknown;
        if (prop !== 'query') return method.bind(target);
        return async (...args: unknown[]) => {
          await hook(target, args[0]);
          return method.apply(target, args);
        };
      },
    });
  return new Proxy(pool, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      if (prop === 'connect') return async () => watched(await target.connect());
      return (value as (...args: unknown[]) => unknown).bind(target);
    },
  });
}

/** The real pool, with `hook` awaited before each commit of a transaction that wrote something. */
function beforeWriteCommits(pool: Pool, hook: () => Promise<void> | void): Pool {
  return watchedPool(pool, async (client, query) => {
    if (query !== 'COMMIT') return;
    const { rows } = await client.query<{ xid: string | null }>(
      'select pg_current_xact_id_if_assigned()::text as xid',
    );
    if (rows[0]?.xid !== null) await hook();
  });
}

/** The real pool, whose first write statement fails with `sqlState`, as `failed` is told. */
function failingFirstWrite(pool: Pool, sqlState: string, failed: () => void): Pool {
  let done = false;
  return watchedPool(pool, (_client, query) => {
    const text = typeof query === 'string' ? query : (query as { text?: string }).text;
    if (done || !/^\s*(?:insert|update|delete)\b/i.test(text ?? '')) return;
    done = true;
    failed();
    throw Object.assign(new Error('the database ended it'), { code: sqlState });
  });
}

describe('the telemetry of the operations on teams (053 tasks 7.3 and 7.4)', () => {
  const pool = connect(databaseUrl()).$client;
  const ownerDb = connectAsOwner(databaseUrl());
  const seeds = teamSeeds(pool, ownerDb);
  const teams = createTeamService({ pool, authz });
  let harness: TelemetryTestHarness;

  beforeAll(async () => {
    if ('error' in registration) throw new Error('no harness', { cause: registration.error });
    harness = registration.harness;
    await runMigrations(ownerDb.$client);
  }, 60_000);

  beforeEach(async () => {
    await harness.reset();
  });

  afterAll(async () => {
    await harness.shutdown();
    await endQuietly(pool);
    await endQuietly(ownerDb.$client);
  }, 60_000);

  /** Every event of a change of access, with all it says. */
  function accessEvents() {
    return [MEMBERSHIP_CHANGED, TEAM_DELETED].flatMap((name) =>
      finishedLogRecords(harness.logExporter, name).map(({ eventName, body, attributes }) => ({
        eventName,
        body,
        attributes,
      })),
    );
  }

  function whoAsked({ tenantId, actor }: CallerContext) {
    return {
      'tayzu.tenant.id': tenantId,
      'tayzu.actor.type': actor.type,
      'tayzu.actor.id': actor.id,
    };
  }

  const personRowId = async (tenantId: string, person: string) =>
    entityRowId(ownerDb, tenantId, await blueprintRowId(ownerDb, tenantId, '_user'), person);

  async function createOwned(tenantId: string, title: string): Promise<void> {
    await createBlueprintService({ pool, authz }).create(
      system(tenantId),
      blueprintInput('service', {
        relations: {
          ownerTeam: { title: { en: 'Team' }, target: '_team', many: false, required: false },
        },
      }),
    );
    await seeds.entities.create(system(tenantId), {
      blueprint: 'service',
      identifier: 'owned',
      title,
      spec: { relations: { ownerTeam: 'payments' } },
    });
  }

  it('The event of a change', async () => {
    const tenantId = await seeds.newTenant('payments');
    const person = await seeds.seedPerson(tenantId);
    const admin = caller(tenantId, 'admin');
    const membership = { team: 'payments', user: person };
    const event = (change: string, entityId: string) => ({
      eventName: MEMBERSHIP_CHANGED,
      body: undefined,
      // Exactly these, so no email and no system actor.
      attributes: {
        ...whoAsked(admin),
        [TEAM_IDENTIFIER]: 'payments',
        'tayzu.catalog.team.change': change,
        'tayzu.catalog.entity.id': entityId,
      },
    });
    const entityId = await personRowId(tenantId, person);

    await teams.addMember(admin, membership);
    await teams.addMember(admin, membership);
    expect(accessEvents()).toEqual([event('added', entityId)]);

    await teams.removeMember(admin, membership);
    await teams.removeMember(admin, membership);
    expect(accessEvents()).toEqual([event('added', entityId), event('removed', entityId)]);
  }, 60_000);

  it.each([0, 2])(
    'a deleted team with %d members has one event, with the count',
    async (count) => {
      const tenantId = await seeds.newTenant('payments');
      for (let n = 0; n < count; n += 1) await seeds.seedPerson(tenantId, { teams: ['payments'] });
      const admin = caller(tenantId, 'admin');

      await teams.delete(admin, { team: 'payments' });

      expect(finishedLogRecords(harness.logExporter, TEAM_DELETED)).toHaveLength(1);
      expect(accessEvents()).toContainEqual({
        eventName: TEAM_DELETED,
        body: undefined,
        attributes: {
          ...whoAsked(admin),
          [TEAM_IDENTIFIER]: 'payments',
          'tayzu.catalog.team.members_removed': count,
        },
      });
    },
    60_000,
  );

  describe('the event comes after the commit', () => {
    const CHANGES = [
      ['addMember', false, MEMBERSHIP_CHANGED],
      ['removeMember', true, MEMBERSHIP_CHANGED],
      ['delete', true, TEAM_DELETED],
    ] as const;

    async function setUp(operation: (typeof CHANGES)[number][0], isMember: boolean) {
      const tenantId = await seeds.newTenant('payments');
      const user = await seeds.seedPerson(tenantId, isMember ? { teams: ['payments'] } : {});
      const admin = caller(tenantId, 'admin');
      return (onCommit: () => void) => {
        const watched = createTeamService({ pool: beforeWriteCommits(pool, onCommit), authz });
        return operation === 'delete'
          ? watched.delete(admin, { team: 'payments' })
          : watched[operation](admin, { team: 'payments', user });
      };
    }

    it.each(CHANGES)('%s: none before it, and one after', async (operation, isMember, name) => {
      const run = await setUp(operation, isMember);
      const before: number[] = [];
      await run(() => before.push(accessEvents().length));

      expect(before.length, 'not vacuous: it wrote').toBeGreaterThan(0);
      expect(new Set(before)).toEqual(new Set([0]));
      expect(finishedLogRecords(harness.logExporter, name)).toHaveLength(1);
    });

    it.each(CHANGES)('%s: none when it fails', async (operation, isMember) => {
      const run = await setUp(operation, isMember);
      await expect(
        run(() => {
          throw new Error('the commit fails');
        }),
      ).rejects.toThrow('the commit fails');

      expect(accessEvents()).toEqual([]);
    });
  });

  describe('a deadlock that is tried again is not an internal error (design D4, D5)', () => {
    const DEADLOCK = '40P01';
    const DISK_FULL = '53100';

    it.each([
      ['addMember', false],
      ['removeMember', true],
      ['delete', true],
    ] as const)('%s', async (operation, isMember) => {
      async function run(sqlState: string) {
        const tenantId = await seeds.newTenant('payments');
        const user = await seeds.seedPerson(tenantId, isMember ? { teams: ['payments'] } : {});
        const admin = caller(tenantId, 'admin');
        await harness.reset();
        let failures = 0;
        const failing = createTeamService({
          pool: failingFirstWrite(pool, sqlState, () => (failures += 1)),
          authz,
        });
        const succeeded = await (
          operation === 'delete'
            ? failing.delete(admin, { team: 'payments' })
            : failing[operation](admin, { team: 'payments', user })
        ).then(
          () => true,
          () => false,
        );
        const logged = finishedLogRecords(harness.logExporter, 'catalog.internal_error');
        return { failures, succeeded, events: accessEvents().length, logged: logged.length > 0 };
      }

      expect(await run(DEADLOCK)).toEqual({
        failures: 1,
        succeeded: true,
        events: 1,
        logged: false,
      });
      // Not vacuous: another error in the same place is logged, and is not tried again.
      expect(await run(DISK_FULL)).toEqual({
        failures: 1,
        succeeded: false,
        events: 0,
        logged: true,
      });
    });
  });

  it('a refused operation, a new team and a new title have no event', async () => {
    const tenantId = await seeds.newTenant('payments');
    const person = await seeds.seedPerson(tenantId, { teams: ['payments'] });
    const service = await seeds.seedPerson(tenantId, { accountKind: 'service' });
    await createOwned(tenantId, 'Owned');
    const admin = caller(tenantId, 'admin');
    const member = caller(tenantId, 'member');
    const membership = { team: 'payments', user: person };

    const codes = [];
    for (const call of [
      () => teams.create(admin, { identifier: 'platform', title: 'Platform' }),
      () => teams.update(admin, { team: 'payments', title: 'New', expectedVersion: 1 }),
      () => teams.addMember(member, { team: 'platform', user: person }),
      () => teams.removeMember(member, membership),
      () => teams.delete(member, { team: 'payments' }),
      () => teams.addMember(admin, { team: 'payments', user: service }),
      () => teams.addMember(admin, { team: 'missing', user: person }),
      () => teams.removeMember(admin, { team: 'payments', user: 'nobody@example.test' }),
      () => teams.delete(admin, { team: 'payments' }),
    ]) {
      codes.push((await answer(call()))['code']);
    }

    expect(codes).toEqual([
      'ok',
      'ok',
      'AUTH_FORBIDDEN',
      'AUTH_FORBIDDEN',
      'AUTH_FORBIDDEN',
      'CATALOG_VALIDATION_FAILED',
      'CATALOG_NOT_FOUND',
      'CATALOG_NOT_FOUND',
      'CATALOG_REFERENCE_VIOLATION',
    ]);
    expect(accessEvents()).toEqual([]);
  }, 60_000);

  it('No name, email, title, description or malformed identifier reaches a signal or an error', async () => {
    // One for each text, so that a failure says which one.
    const marker = (what: string) => `${what}-marker-${randomUUID().slice(0, 8)}`;
    const [name, email, title, description, malformed] = [
      marker('name'),
      `${marker('email')}@example.test`,
      marker('title'),
      marker('description'),
      `${marker('malformed')} is not one`,
    ];
    const tenantId = await seeds.newTenant('payments');
    const admin = caller(tenantId, 'admin');
    const member = caller(tenantId, 'member');
    const seedPerson = (identifier: string, properties: Record<string, unknown>) =>
      seeds.entities.create(system(tenantId), {
        blueprint: '_user',
        identifier,
        title: name,
        spec: { properties },
      });
    const disabled = `disabled-${email}`;
    const service = `service-${email}`;
    await seedPerson(email, { status: 'Active' });
    await seedPerson(disabled, { status: 'Disabled' });
    await seedPerson(service, { status: 'Active', accountKind: 'service' });
    const texts = { title, description };
    const membership = { team: 'payments', user: email };
    const full = createTeamService({
      pool,
      authz,
      limits: { ...defaultCatalogLimits, team: { teamsPerUser: 0, teamsPerTenant: 0 } },
    });

    const outcomes: [string, Promise<unknown>][] = [];
    const run = async (code: string, call: Promise<unknown>) => {
      outcomes.push([code, call]);
      await call.catch(() => undefined);
    };
    // Every operation, on success...
    await run('ok', teams.create(admin, { identifier: 'platform', ...texts }));
    await run('ok', teams.update(admin, { team: 'payments', ...texts, expectedVersion: 1 }));
    await run('ok', teams.addMember(admin, membership));
    await run('ok', teams.removeMember(admin, membership));
    await run('ok', teams.addMember(admin, { ...membership, team: 'platform' }));
    await run('ok', teams.delete(admin, { team: 'platform' }));
    // ...and refused by each check.
    await createOwned(tenantId, title);
    const invalid = 'CATALOG_VALIDATION_FAILED';
    await run('CATALOG_ALREADY_EXISTS', teams.create(admin, { identifier: 'payments', ...texts }));
    await run('AUTH_FORBIDDEN', teams.create(member, { identifier: 'platform', ...texts }));
    await run('CATALOG_LIMIT_EXCEEDED', full.create(admin, { identifier: 'platform', ...texts }));
    await run(invalid, teams.create(admin, { identifier: malformed, ...texts }));
    for (const long of [{ title: title.repeat(20) }, { title, description: title.repeat(40) }]) {
      await run(invalid, teams.create(admin, { identifier: 'platform', ...long }));
      await run(invalid, teams.update(admin, { team: 'payments', ...long, expectedVersion: 2 }));
    }
    const change = { ...texts, expectedVersion: 1 };
    await run('CATALOG_VERSION_CONFLICT', teams.update(admin, { team: 'payments', ...change }));
    await run('CATALOG_NOT_FOUND', teams.update(admin, { team: 'missing', ...change }));
    await run('AUTH_FORBIDDEN', teams.update(member, { team: 'payments', ...change }));
    await run(invalid, teams.update(admin, { team: malformed, ...change }));
    for (const operation of ['addMember', 'removeMember'] as const) {
      await run('AUTH_FORBIDDEN', teams[operation](member, membership));
      await run(invalid, teams[operation](admin, { ...membership, team: malformed }));
      await run(invalid, teams[operation](admin, { ...membership, user: malformed }));
      const nobody = { ...membership, user: `nobody-${email}` };
      await run('CATALOG_NOT_FOUND', teams[operation](admin, nobody));
    }
    await run(invalid, teams.addMember(admin, { ...membership, user: disabled }));
    await run(invalid, teams.addMember(admin, { ...membership, user: service }));
    await run('CATALOG_LIMIT_EXCEEDED', full.addMember(admin, membership));
    await run('AUTH_FORBIDDEN', teams.delete(member, { team: 'payments' }));
    await run(invalid, teams.delete(admin, { team: malformed }));
    await run('CATALOG_REFERENCE_VIOLATION', teams.delete(admin, { team: 'payments' }));

    const answers = await Promise.all(outcomes.map(([, call]) => answer(call)));
    expect(answers.map(({ code }) => code)).toEqual(outcomes.map(([code]) => code));

    // ...and by the database, whose error has the text of the failed statement.
    await ownerDb.$client.query('update catalog_entity set version = $1 where tenant_id = $2', [
      MAX_VERSION,
      tenantId,
    ]);
    // Another title, because a write that changes nothing is not one.
    const last = { title: `${title} 2`, description, expectedVersion: MAX_VERSION };
    for (const call of [
      () => teams.update(admin, { team: 'payments', ...last }),
      () => teams.addMember(admin, membership),
    ]) {
      expect((await answer(call()))['code'], 'an error with no code of ours').toBeUndefined();
    }

    await harness.forceFlush();
    const spans = harness.spanExporter.getFinishedSpans();
    const logs = [...harness.logExporter.getFinishedLogRecords()];
    const exported = JSON.stringify([
      spans.map((span) => [span.name, span.attributes, span.events, span.status]),
      harness.metricExporter
        .getMetrics()
        .flatMap(({ scopeMetrics }) => scopeMetrics)
        .flatMap(({ metrics }) => metrics)
        .map(({ descriptor, dataPoints }) => [
          descriptor.name,
          dataPoints.map(({ attributes }) => attributes),
        ]),
      logs.map(({ eventName, body, attributes }) => [eventName, body, attributes]),
    ]);
    expect(finishedLogRecords(harness.logExporter, 'catalog.internal_error')).not.toEqual([]);
    for (const text of [name, email, title, description, malformed]) {
      expect(exported, 'no span, metric or log').not.toContain(text);
      expect(JSON.stringify(answers), 'no error').not.toContain(text);
    }

    // The team of a span is an identifier, or nothing of what the caller sent.
    for (const spanName of TEAM_SPANS) {
      const identifiers = finishedSpans(harness.spanExporter, spanName).map(
        ({ attributes }) => attributes[TEAM_IDENTIFIER],
      );
      expect(identifiers, spanName).toContain('payments');
      for (const identifier of identifiers) {
        expect([undefined, '_', 'payments', 'platform', 'missing']).toContain(identifier);
      }
    }
  }, 120_000);
});
