/**
 * The share of the database that `entities.query` gets (005 task 6.4, design D5 and D6, spec
 * catalog-query "A filter is limited before it runs"). The API is in `entities-query.int.test.ts`.
 *
 * The searches in progress are counted before a connection is taken, so one too many takes none. A
 * caller is a tenant, an actor type and an actor id.
 *
 * No test depends on a slow query. A search "runs" while its connection is held back by a gate, and it
 * is "too slow" when its connection sleeps before the page: PostgreSQL then cancels it by the timeout
 * that the operation has set, which is far shorter than the sleep.
 */
import { runMigrations } from '@tayzu/db';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
} from './__fixtures__/blueprint-test-helpers.js';
import {
  and,
  callerOf,
  EVERY_ENTITY,
  gate,
  isPage,
  observedAuthz,
  observedPool,
  refusal,
  rule,
  type CallerOptions,
  type Statement,
} from './__fixtures__/entities-query-helpers.js';
import { isCatalogError } from '../domain/errors.js';
import { pgErrorInfo } from '../persistence/db-errors.js';
import { seedCatalog, type World } from '../persistence/__fixtures__/filter-seed.js';
import { authz } from './__fixtures__/authz-test-helpers.js';
import { createEntityService, type EntityService } from './entities.js';

const CONCURRENCY = {
  code: 'CATALOG_LIMIT_EXCEEDED',
  details: { limit: 'filter.concurrency' },
};
const DURATION = { code: 'CATALOG_LIMIT_EXCEEDED', details: { limit: 'filter.duration' } };
const QUERY_CANCELED = '57014';
const SEARCH = { blueprint: 'service', query: EVERY_ENTITY };

const pool = connect(databaseUrl()).$client;
const owner = connectAsOwner(databaseUrl());
let world: World;
let other: World;

beforeAll(async () => {
  await runMigrations(owner.$client);
  world = await seedCatalog(owner, { service: { a: {}, b: {} } });
  other = await seedCatalog(owner, { service: { theirs: {} } });
}, 60_000);

afterAll(async () => {
  await endQuietly(pool);
  await endQuietly(owner.$client);
}, 60_000);

/** Before the page, on its connection. The sleep ends by the timeout of the transaction. */
const sleepBeforePage = (statement: Statement, client: PoolClient) =>
  isPage(statement) ? client.query('select pg_sleep(30)') : undefined;

/** The same for an operation that waits 5 s: the real cancellation, sooner. */
const cancelPage = (statement: Statement, client: PoolClient) =>
  isPage(statement)
    ? client
        .query(`select set_config('statement_timeout', '50', true)`)
        .then(() => client.query('select pg_sleep(30)'))
    : undefined;

async function thrownBy(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe('the time limit', () => {
  /** The timeout of each transaction. */
  const timeouts = (statements: readonly Statement[]) =>
    statements
      .filter(({ text }) => text.includes('statement_timeout'))
      .map(({ values }) => values.at(-1));

  it('a search over its time fails with filter.duration, and gives its connection back', async () => {
    const { pool: slow } = observedPool(pool, { statement: sleepBeforePage });
    const entities = createEntityService({
      pool: slow,
      authz,
      query: { statementTimeoutMs: 100 },
    });

    const answer = await refusal(entities.query(callerOf(world.tenantId), SEARCH));

    expect(answer).toMatchObject(DURATION);
    expect(answer.paths).toEqual([]);
    expect(pool.idleCount).toBe(pool.totalCount);
  });

  it('it is 3 seconds, or the option, and no other operation changes', async () => {
    const { pool: observed, statements } = observedPool(pool);
    const caller = callerOf(world.tenantId);

    await createEntityService({ pool: observed, authz }).query(caller, SEARCH);
    expect(timeouts(statements.splice(0))).toEqual(['3000']);

    const other = createEntityService({
      pool: observed,
      authz,
      query: { statementTimeoutMs: 1234 },
    });
    await other.query(caller, SEARCH);
    expect(timeouts(statements.splice(0))).toEqual(['1234']);

    await other.list(caller, { blueprint: 'service' });
    await other.search(caller, { q: 'aa' });
    expect(timeouts(statements)).toEqual(['5000', '5000']);
  });

  it('a list over its time is an internal error, as before', async () => {
    const { pool: slow } = observedPool(pool, { statement: cancelPage });
    const entities = createEntityService({ pool: slow, authz });

    const error = await thrownBy(entities.list(callerOf(world.tenantId), { blueprint: 'service' }));

    expect(pgErrorInfo(error).code).toBe(QUERY_CANCELED);
    expect(isCatalogError(error)).toBe(false);
  });

  it('another error of the database is not taken for the time limit', async () => {
    const { pool: broken } = observedPool(pool, {
      statement: (statement, client) =>
        isPage(statement) ? client.query('select 1 / 0') : undefined,
    });
    const entities = createEntityService({ pool: broken, authz });

    const error = await thrownBy(entities.query(callerOf(world.tenantId), SEARCH));

    expect(pgErrorInfo(error).code).toBe('22012');
    expect(isCatalogError(error)).toBe(false);
  });
});

describe('the searches at once', () => {
  /** A service whose searches wait for `release` before they get a connection. */
  function held(query?: { maxPerCaller?: number; maxPerTenant?: number }) {
    const { opened, open } = gate();
    const { pool: gated, counts } = observedPool(pool, { connect: () => opened });
    const entities = createEntityService({ pool: gated, authz, ...(query && { query }) });
    const running: Promise<string[]>[] = [];

    /** Starts a search, and waits until it asks for its connection. */
    async function start(options: CallerOptions = {}, tenantId = world.tenantId): Promise<void> {
      const before = counts.connections;
      const search = entities
        .query(callerOf(tenantId, options), SEARCH)
        .then(({ items }) => items.map(({ identifier }) => identifier));
      running.push(search);
      // A refusal is reported here, not after a wait.
      await Promise.race([
        search,
        vi.waitFor(() => {
          expect(counts.connections).toBe(before + 1);
        }),
      ]);
    }

    /** One more is refused, and asks for no connection. */
    async function refused(options: CallerOptions = {}): Promise<void> {
      const before = counts.connections;
      const call = refusal(entities.query(callerOf(world.tenantId, options), SEARCH));
      expect(await call).toMatchObject(CONCURRENCY);
      expect(counts.connections).toBe(before);
    }

    async function release(): Promise<string[][]> {
      open();
      return Promise.all(running);
    }
    return { entities, start, refused, release };
  }

  it('Too many searches at once', async () => {
    const { start, refused, release } = held();
    for (let count = 0; count < 3; count += 1) await start({ id: 'ana' });

    await refused({ id: 'ana' });
    await start({ id: 'bob' });

    expect(await release()).toEqual(Array.from({ length: 4 }, () => ['a', 'b']));
  });

  it('a tenant has five, whoever asks, and another tenant has its own', async () => {
    const { start, refused, release } = held();
    for (const id of ['ana', 'ana', 'bob', 'bob', 'eve']) await start({ id });

    await refused({ id: 'eve' });
    await refused({ id: 'new' });
    await start({ id: 'ana' }, other.tenantId);

    expect((await release()).at(-1)).toEqual(['theirs']);
  });

  it('a caller is a tenant, an actor type and an actor id', async () => {
    const { start, refused, release } = held({ maxPerCaller: 1, maxPerTenant: 10 });
    await start({ id: 'ana' });

    await start({ id: 'ana' }, other.tenantId);
    await start({ id: 'ana', type: 'integration' });
    await start({ id: 'bob' });
    // Nothing else of the context makes another caller.
    await refused({ id: 'ana', teams: ['platform'], userIdentifier: 'ana@example.com' });

    expect(await release()).toHaveLength(4);
  });

  it('a refused search takes no place, and frees none', async () => {
    const { start, refused, release } = held({ maxPerCaller: 1, maxPerTenant: 2 });
    await start({ id: 'ana' });
    for (let count = 0; count < 3; count += 1) await refused({ id: 'ana' });

    await start({ id: 'bob' });
    await refused({ id: 'eve' });
    await refused({ id: 'ana' });

    expect(await release()).toHaveLength(2);
  });

  it('only searches count: the other operations run', async () => {
    const { entities, start, release } = held({ maxPerCaller: 1, maxPerTenant: 1 });
    await start();

    const caller = callerOf(world.tenantId);
    const listed = entities.list(caller, { blueprint: 'service' });
    const found = entities.get(caller, { blueprint: 'service', identifier: 'a' });

    await release();
    expect((await listed).items).toHaveLength(2);
    expect((await found).identifier).toBe('a');
  });

  describe('a place is free again', () => {
    type Outcome = 'success' | 'no connection' | 'timeout' | 'database error' | 'Cerbos error';
    let outcome: Outcome = 'success';
    const { pool: failing } = observedPool(pool, {
      connect: () => {
        if (outcome === 'no connection') throw new Error('no connection');
      },
      statement: (statement, client) => {
        if (!isPage(statement)) return undefined;
        if (outcome === 'timeout') return client.query('select pg_sleep(30)');
        return outcome === 'database error' ? client.query('select 1 / 0') : undefined;
      },
    });
    const { client } = observedAuthz(() => {
      if (outcome === 'Cerbos error') throw new Error('no Cerbos');
      return { kind: 'KIND_ALWAYS_ALLOWED' };
    });
    const search = (service: EntityService, input: object = {}) =>
      service.query(callerOf(world.tenantId), { ...SEARCH, ...input });

    it.each<[string, Outcome, object?]>([
      ['a success', 'success'],
      ['a filter of the wrong shape', 'success', { query: {} }],
      ['an unknown property', 'success', { query: and(rule('nothing', '=', 'x')) }],
      ['an unknown blueprint', 'success', { blueprint: 'missing' }],
      ['a timeout', 'timeout'],
      ['an error of the database', 'database error'],
      ['an error of Cerbos', 'Cerbos error'],
      ['no connection', 'no connection'],
    ])('after %s', async (name, result, input) => {
      const entities = createEntityService({
        pool: failing,
        authz: client,
        query: { statementTimeoutMs: 1000, maxPerCaller: 1, maxPerTenant: 1 },
      });

      // Twice, so that a place lost by the first is seen by the second.
      for (let count = 0; count < 2; count += 1) {
        outcome = result;
        const error = await thrownBy(search(entities, input));
        outcome = 'success';

        expect(error === undefined, String(error)).toBe(name === 'a success');
        const details = isCatalogError(error) ? error.details : undefined;
        expect(details).not.toEqual(CONCURRENCY.details);
        expect((await search(entities)).items).toHaveLength(2);
      }
    });
  });
});
