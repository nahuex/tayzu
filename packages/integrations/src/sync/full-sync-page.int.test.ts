/**
 * Integration tests of tasks 4.1 and 4.2 of 056-integration-and-expression-throughput (design D1,
 * D2): a page is compared before it is written, and what changed is written four at a time. The
 * scenarios are of `specs/integrations/spec.md`.
 */
import { setTimeout as sleep } from 'node:timers/promises';

import { CatalogError, type EntityService } from '@tayzu/catalog';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  connectAsOwner,
  databaseUrl,
  endQuietly,
} from '../../../catalog/src/service/__fixtures__/blueprint-test-helpers.js';
import { gate } from '../../../catalog/src/service/__fixtures__/entities-query-helpers.js';
import { costOf } from './__fixtures__/sync-cost.js';
import {
  counts,
  countsOf,
  openSyncWorld,
  REPOSITORIES,
  repositories,
  repository,
} from './__fixtures__/sync-world.js';

const world = openSyncWorld();
const owner = connectAsOwner(databaseUrl()).$client;

beforeAll(() => world.prepare());
afterAll(async () => {
  await world.close();
  await endQuietly(owner);
});

const MAX_WRITES = 4;
/** How long a write waits for others that never come. Only a test that fails takes it. */
const PATIENCE_MS = 4_000;

const DEPENDENT_REPOSITORIES = { ...REPOSITORIES, relations: { dependsOn: '.dependsOn' } };
const letters = (names: string) => names.split('');
const named = (names: string) => letters(names).map((name) => repository(name));

/** Waits for `size` calls of `arrive`. `met` is false when they did not come in time. */
function meeting(size: number) {
  const { opened, open } = gate();
  let arrived = 0;
  let state: 'waiting' | 'met' | 'late' = 'waiting';
  return {
    met: () => state === 'met',
    arrive(): void {
      arrived += 1;
      if (arrived < size || state !== 'waiting') return;
      state = 'met';
      open();
    },
    async wait(): Promise<void> {
      await Promise.race([opened, sleep(PATIENCE_MS, undefined, { ref: false })]);
      if (state === 'waiting') state = 'late';
      open();
    },
  };
}

interface WatchHooks {
  /** Before a write goes to the catalog. `tries` is 1 the first time that the entity is written. */
  readonly beforeWrite?: (name: string, tries: number) => Promise<unknown> | undefined;
  readonly afterWrite?: (name: string) => void;
}

/** The entity service, with what the sync asks of it. */
function watched({ beforeWrite, afterWrite }: WatchHooks = {}) {
  const { entities } = world;
  const read: string[] = [];
  const started: string[] = [];
  const compared: number[] = [];
  const writes = { underWay: 0, most: 0 };

  async function watch<Result>(name: string, write: () => Promise<Result>): Promise<Result> {
    started.push(name);
    writes.underWay += 1;
    writes.most = Math.max(writes.most, writes.underWay);
    try {
      await beforeWrite?.(name, started.filter((each) => each === name).length);
      return await write();
    } finally {
      writes.underWay -= 1;
      afterWrite?.(name);
    }
  }

  const service: EntityService = {
    ...entities,
    compare: (context, input) => {
      compared.push(input.entities.length);
      return entities.compare(context, input);
    },
    get: (context, input) => {
      read.push(input.identifier);
      return entities.get(context, input);
    },
    create: (context, input) => watch(input.identifier, () => entities.create(context, input)),
    upsert: (context, input) => watch(input.identifier, () => entities.upsert(context, input)),
  };
  return { service, read, started, compared, writes };
}

const sum = (numbers: readonly number[]) => numbers.reduce((total, each) => total + each, 0);

describe('a page is compared first (task 4.1)', () => {
  it('Nothing changed, at a bounded cost', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    const all = repositories(200);
    github.source.set('repository', all.slice(0, 100), all.slice(100));
    expect(await github.sync()).toMatchObject({ state: 'succeeded' });
    const { service, read, started, compared } = watched();

    const { report, transactions, questions } = await costOf(world, () =>
      github.sync({ entities: service }),
    );

    expect(report).toMatchObject({ state: 'succeeded', problemCount: 0 });
    expect(countsOf(report, 'repository')).toEqual(counts({ unchanged: 200 }));
    expect(started).toEqual([]);
    expect(read).toEqual([]);
    expect(sum(compared)).toBe(200);
    // For each of the two pages, and what a run does once (D5).
    expect(transactions).toBeLessThanOrEqual(2 * 5 + 20);
    expect(questions).toBeLessThanOrEqual(2 * 4 + 20);
  });

  it('only what changed is written', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    github.source.set('repository', named('abcde'));
    await github.sync();
    github.source.set('repository', [
      ...named('ab'),
      repository('c', { stars: 9 }),
      ...named('def'),
    ]);
    const { service, started } = watched();

    const report = await github.sync({ entities: service });

    expect(countsOf(report, 'repository')).toEqual(
      counts({ created: 1, updated: 1, unchanged: 4 }),
    );
    expect(started.sort()).toEqual(['c', 'f']);
    expect((await tenant.find('service', 'c'))?.spec.properties).toMatchObject({ stars: 9 });
  });

  it('The same entity twice in a page', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    github.source.set('repository', [repository('api', { stars: 2 })]);
    await github.sync();
    github.source.set('repository', [
      repository('api', { stars: 1 }),
      repository('api', { stars: 2 }),
    ]);

    const report = await github.sync();

    expect((await tenant.find('service', 'api'))?.spec.properties).toMatchObject({ stars: 2 });
    expect(countsOf(report, 'repository')).toEqual(counts({ updated: 2 }));
  });

  it('a page with more than 100 entities is compared in parts', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect({
      ...REPOSITORIES,
      itemsToParse: '.parts',
      identifier: '.item.name',
      title: '.item.title',
      properties: { stars: '.item.stars' },
    });
    const all = repositories(150);
    github.source.set(
      'repository',
      Array.from({ length: 10 }, (_, index) => ({ parts: all.slice(index * 15, index * 15 + 15) })),
    );
    expect(countsOf(await github.sync(), 'repository')).toEqual(counts({ created: 150 }));
    const { service, started, compared } = watched();

    const report = await github.sync({ entities: service });

    expect(report).toMatchObject({ state: 'succeeded', problemCount: 0 });
    expect(countsOf(report, 'repository')).toEqual(counts({ unchanged: 150 }));
    expect(started).toEqual([]);
    expect(sum(compared)).toBe(150);
    expect(Math.max(...compared)).toBeLessThanOrEqual(100);
  });

  it('A person changed an entity: it has the value of GitHub again', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    github.source.set('repository', named('ab'));
    await github.sync();
    await tenant.edit('service', 'a', { properties: { stars: 1000, notes: 'Ask Ana' } });

    const report = await github.sync();

    expect(countsOf(report, 'repository')).toEqual(counts({ updated: 1, unchanged: 1 }));
    expect((await tenant.find('service', 'a'))?.spec.properties).toMatchObject({
      stars: 1,
      notes: 'Ask Ana',
    });
  });

  it('an entity that did not change is recorded with who created it', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    await tenant.edit('service', 'theirs', {
      properties: { stars: 1, language: 'go', tags: ['core'] },
    });
    github.source.set('repository', [repository('ours')]);
    await github.sync();
    github.source.set('repository', [repository('ours'), repository('theirs')]);

    const report = await github.sync();

    expect(countsOf(report, 'repository')).toEqual(counts({ unchanged: 2 }));
    expect(await github.saysItCreated('service', 'ours')).toBe(true);
    expect(await github.saysItCreated('service', 'theirs')).toBe(false);
  });
});

describe('four writes at once (task 4.2)', () => {
  it('never writes more than four', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    github.source.set('repository', named('abcdefghijkl'));
    const four = meeting(MAX_WRITES);
    const { service, writes } = watched({
      beforeWrite: async () => {
        four.arrive();
        await four.wait();
        // A fifth one would start now.
        await sleep(20);
      },
    });

    const report = await github.sync({ entities: service });

    expect(four.met(), 'four writes at once').toBe(true);
    expect(writes.most).toBe(MAX_WRITES);
    expect(report).toMatchObject({ state: 'succeeded', problemCount: 0 });
    expect(countsOf(report, 'repository')).toEqual(counts({ created: 12 }));
  });

  it('writes two with the same identifier in their order, and never at once', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    github.source.set('repository', [
      repository('a', { stars: 1 }),
      repository('b'),
      repository('a', { stars: 2 }),
      repository('c'),
      repository('a', { stars: 3 }),
    ]);
    const others = meeting(2);
    let ofTheSame = 0;
    const { service, started } = watched({
      beforeWrite: async (name, tries) => {
        if (name !== 'a' || tries > 1) return;
        await others.wait();
        ofTheSame = started.filter((each) => each === 'a').length;
      },
      afterWrite: (name) => {
        if (name !== 'a') others.arrive();
      },
    });

    const report = await github.sync({ entities: service });

    expect(others.met(), 'the others are written meanwhile').toBe(true);
    expect(ofTheSame).toBe(1);
    expect(countsOf(report, 'repository')).toEqual(counts({ created: 3, updated: 2 }));
    expect(report.problemCount).toBe(0);
    expect((await tenant.find('service', 'a'))?.spec.properties).toMatchObject({ stars: 3 });
  });

  it('reports in the order of the page, and not in the order in which the writes end', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    github.source.set(
      'repository',
      letters('abcdef').map((name) => repository(name, name === 'b' ? {} : { language: 5 })),
    );
    const others = meeting(3);
    const { service } = watched({
      beforeWrite: (name) => (name === 'a' ? others.wait() : undefined),
      afterWrite: (name) => {
        if (name !== 'a') others.arrive();
      },
    });

    const report = await github.sync({ entities: service });

    expect(others.met(), 'three others end before the first one').toBe(true);
    expect(report.problems.map(({ entity }) => entity)).toEqual(letters('acdef'));
    expect(countsOf(report, 'repository')).toEqual(counts({ created: 1, failed: 5 }));
  });

  it('A run that stops in the middle of a page', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    github.source.set('repository', named('abcdefghij'));
    const controller = new AbortController();
    const four = meeting(MAX_WRITES);
    const { service, started } = watched({
      beforeWrite: async () => {
        four.arrive();
        await four.wait();
        controller.abort();
      },
    });

    const report = await github.sync({ entities: service, signal: controller.signal });

    expect(four.met(), 'four writes under way').toBe(true);
    expect(report.state).toBe('aborted');
    expect(countsOf(report, 'repository')).toEqual(counts({ created: 4 }));
    expect(started).toHaveLength(4);
    expect(await tenant.identifiers('service')).toEqual(started.sort());

    const next = await github.sync();

    expect(next.state).toBe('succeeded');
    expect(countsOf(next, 'repository')).toEqual(counts({ created: 6, unchanged: 4 }));
    expect(await tenant.identifiers('service')).toEqual(letters('abcdefghij'));
  });

  it('when writes throw, the others end, none starts, and the first in the page goes on', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    github.source.set('repository', named('abcdefgh'));
    const errors = new Map(letters('ac').map((name) => [name, new Error(`The write of ${name}`)]));
    const four = meeting(MAX_WRITES);
    const thrown = meeting(1);
    const { service, started } = watched({
      beforeWrite: async (name) => {
        four.arrive();
        await four.wait();
        // The third one is the first to throw.
        if (name !== 'c') await thrown.wait();
        const error = errors.get(name);
        if (error) throw error;
      },
      afterWrite: (name) => {
        if (name === 'c') thrown.arrive();
      },
    });

    const error: unknown = await github
      .sync({ entities: service })
      .catch((reason: unknown) => reason);

    expect(four.met(), 'four writes under way').toBe(true);
    expect(error).toBe(errors.get('a'));
    expect(started.sort()).toEqual(letters('abcd'));
    expect(await tenant.identifiers('service')).toEqual(['b', 'd']);
  });

  it('a write that finds a conflict is tried again', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    github.source.set('repository', named('abcdef'));
    const { service, started } = watched({
      beforeWrite: (name, tries) =>
        name === 'c' && tries === 1
          ? Promise.reject(new CatalogError('CATALOG_VERSION_CONFLICT', 'It changed'))
          : undefined,
    });

    const report = await github.sync({ entities: service });

    expect(report).toMatchObject({ state: 'succeeded', problemCount: 0 });
    expect(countsOf(report, 'repository')).toEqual(counts({ created: 6 }));
    expect(started.filter((name) => name === 'c')).toHaveLength(2);
  });

  /**
   * PostgreSQL ends the transaction whose wait reaches `deadlock_timeout` (1 s) first. That is the
   * sync, because the second connection only starts to wait once it sees it waiting.
   */
  it('a deadlock is tried again', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(REPOSITORIES);
    github.source.set('repository', named('a'));
    const { service, started } = watched();
    const other = await owner.connect();
    try {
      await other.query('begin');
      const { rows } = await other.query<{ pid: number }>('select pg_backend_pid() as pid');
      // A write holds its blueprint when it asks for the next number of the history.
      await other.query('select 1 from catalog_tenant_sequence where tenant_id = $1 for update', [
        tenant.tenantId,
      ]);
      const syncing = github.sync({ entities: service });
      // It is awaited below: a failure before that is not an unhandled one.
      syncing.catch(() => undefined);
      await expect
        .poll(
          async () => {
            const waiting = await owner.query(
              'select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
              [rows[0]?.pid],
            );
            return waiting.rowCount;
          },
          { interval: 10, timeout: 10_000 },
        )
        .toBe(1);
      // Rejects with 40P01 if this side were the one that PostgreSQL ends.
      await other.query(
        'select 1 from catalog_blueprint where tenant_id = $1 and identifier = $2 for update',
        [tenant.tenantId, 'service'],
      );
      await other.query('rollback');

      const report = await syncing;

      expect(report).toMatchObject({ state: 'succeeded', problemCount: 0 });
      expect(countsOf(report, 'repository')).toEqual(counts({ created: 1 }));
      expect(started).toEqual(['a', 'a']);
    } finally {
      await other.query('rollback');
      other.release();
    }
  });
});

describe('a page whose entities point at each other (task 4.2)', () => {
  it('a ring that turns around is written with no problem', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(DEPENDENT_REPOSITORIES);
    const names = Array.from({ length: 20 }, (_, index) => `ring-${String(index + 10)}`);
    const targets = (step: number) =>
      names.map((_name, index) => names[(index + step + names.length) % names.length]);
    for (const [step, expected] of [
      [1, { created: 20 }],
      [-1, { updated: 20 }],
    ] as const) {
      github.source.set(
        'repository',
        names.map((name, index) => repository(name, { dependsOn: targets(step)[index] })),
      );

      const report = await github.sync();

      expect(report).toMatchObject({ state: 'succeeded', problems: [], problemCount: 0 });
      expect(countsOf(report, 'repository')).toEqual(counts(expected));
      const stored = await Promise.all(names.map((name) => tenant.find('service', name)));
      expect(stored.map((entity) => entity?.spec.relations)).toEqual(
        targets(step).map((dependsOn) => ({ dependsOn })),
      );
    }
  });

  it('two that start to point at each other are written at once, and none is lost', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(DEPENDENT_REPOSITORIES);
    github.source.set('repository', named('ab'));
    await github.sync();
    github.source.set('repository', [
      repository('a', { dependsOn: 'b' }),
      repository('b', { dependsOn: 'a' }),
    ]);
    const both = meeting(2);
    const { service } = watched({
      beforeWrite: (_name, tries) => {
        if (tries > 1) return undefined;
        both.arrive();
        return both.wait();
      },
    });

    const report = await github.sync({ entities: service });

    expect(both.met(), 'both are written at once').toBe(true);
    expect(report).toMatchObject({ state: 'succeeded', problems: [], problemCount: 0 });
    expect(countsOf(report, 'repository')).toEqual(counts({ updated: 2 }));
    expect((await tenant.find('service', 'a'))?.spec.relations).toEqual({ dependsOn: 'b' });
    expect((await tenant.find('service', 'b'))?.spec.relations).toEqual({ dependsOn: 'a' });
  });

  it('the last of two of an entity wins, also when the first one waited for a target', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(DEPENDENT_REPOSITORIES);
    github.source.set('repository', [
      repository('target'),
      repository('api', { stars: 1, dependsOn: 'target' }),
      repository('api', { stars: 2, dependsOn: null }),
    ]);
    const bothTried = meeting(2);
    const { service } = watched({
      beforeWrite: (name) => (name === 'target' ? bothTried.wait() : undefined),
      afterWrite: (name) => {
        if (name === 'api') bothTried.arrive();
      },
    });

    const report = await github.sync({ entities: service });

    expect(bothTried.met(), 'both are tried before the target exists').toBe(true);
    expect(report).toMatchObject({ state: 'succeeded', problems: [], problemCount: 0 });
    expect((await tenant.find('service', 'api'))?.spec).toMatchObject({
      properties: { stars: 2 },
      relations: {},
    });
  });

  it('an entity that is written again counts once as created', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(DEPENDENT_REPOSITORIES);
    github.source.set('repository', [
      repository('target'),
      repository('api', { stars: 1, dependsOn: 'target' }),
      repository('api', { stars: 2, dependsOn: null }),
    ]);
    const bothTried = meeting(2);
    const { service } = watched({
      beforeWrite: (name) => (name === 'target' ? bothTried.wait() : undefined),
      afterWrite: (name) => {
        if (name === 'api') bothTried.arrive();
      },
    });

    const report = await github.sync({ entities: service });

    expect(await tenant.identifiers('service')).toEqual(['api', 'target']);
    expect(countsOf(report, 'repository')).toEqual(counts({ created: 2, updated: 1 }));
  });

  it('what waits for a target of its own page is written before the next page', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(DEPENDENT_REPOSITORIES);
    github.source.set(
      'repository',
      [repository('dependent', { dependsOn: 'target' }), repository('target')],
      [repository('other')],
    );
    let atTheNextPage: unknown;
    github.source.onPage = async ({ read, page }) => {
      if (read === 1 && page === 2) atTheNextPage = await tenant.find('service', 'dependent');
    };

    // Nothing fits in what waits for the whole run.
    const report = await github.sync({ maxWaitingBytes: 1 });

    expect(report).toMatchObject({ state: 'succeeded', problems: [], problemCount: 0 });
    expect(countsOf(report, 'repository')).toEqual(counts({ created: 3 }));
    expect(atTheNextPage).toMatchObject({ spec: { relations: { dependsOn: 'target' } } });
  });

  it('a target that is being written at the same time does not fill what waits', async () => {
    const tenant = await world.newTenant();
    const github = await tenant.connect(DEPENDENT_REPOSITORIES);
    github.source.set('repository', [
      repository('target'),
      repository('dependent', { dependsOn: 'target' }),
    ]);
    const refused = meeting(1);
    const { service } = watched({
      beforeWrite: (name) => (name === 'target' ? refused.wait() : undefined),
      afterWrite: (name) => {
        if (name === 'dependent') refused.arrive();
      },
    });

    const report = await github.sync({ entities: service, maxWaitingBytes: 1 });

    expect(refused.met(), 'both are written at once').toBe(true);
    expect(report).toMatchObject({ state: 'succeeded', problems: [], problemCount: 0 });
    expect(countsOf(report, 'repository')).toEqual(counts({ created: 2 }));
    expect((await tenant.find('service', 'dependent'))?.spec.relations).toEqual({
      dependsOn: 'target',
    });
  });
});
