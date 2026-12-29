/**
 * Integration tests of task 9.1 of 004-integrations-sdk-core (design D4, D7 to D9, D11): the worker,
 * from the queue to the catalog. The scenarios are of `specs/integrations/spec.md`.
 *
 * It runs on the real time of the database, with short intervals. A wait is for something to happen;
 * what must not happen is checked after `stop`, or after something later happened.
 */
import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';

import type { EntityService } from '@tayzu/catalog';
import { withTenantTransaction } from '@tayzu/db';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { GITHUB_DEFAULTS } from '../adapters/github/defaults.js';
import { SourceError } from '../adapters/types.js';
import { mappingInput, MARKER } from '../mapping/__fixtures__/mapping.js';
import { createEvaluator, type Evaluator } from '../mapping/evaluator.js';
import { WAKE_CHANNEL } from '../queue/listen.js';
import { createQueue, requestRun } from '../queue/queue.js';
import {
  type Gate,
  gate,
  openLiveWorld,
  PULL_REQUEST,
  REPOSITORY,
  REPOSITORY_BY_NAME,
  type ConnectOptions,
  type LiveWorld,
  type WatchedSource,
} from '../sync/__fixtures__/live-world.js';
import { createWorker } from './worker.js';

type Queue = ReturnType<typeof createQueue>;

const NEVER_MS = 3_600_000;
/** Nothing by itself, except looking for work. */
const INTERVALS = {
  lookMs: 40,
  leaseMs: 120_000,
  hourlyMs: NEVER_MS,
  cleanMs: NEVER_MS,
  stalledMs: 180_000,
};
/** A worker may do both when it starts, and then a test would find a run that it did not ask for. */
const WITHOUT_SCHEDULE = {
  requestHourly: () => Promise.resolve(),
  clean: () => Promise.resolve(),
};
const WAIT = { timeout: 15_000, interval: 20 };

/** A repository is an entity of each of the two blueprints, and each one reads its own list. */
const TWO_RESOURCES = mappingInput(REPOSITORY_BY_NAME, {
  ...REPOSITORY_BY_NAME,
  properties: {},
  blueprint: `"${PULL_REQUEST}"`,
});

let world: LiveWorld;
let queue: Queue;
let source: WatchedSource;
let logged: unknown[];
const stops: (() => Promise<void>)[] = [];

beforeAll(async () => {
  world = await openLiveWorld();
}, 120_000);

afterAll(async () => {
  await world.close();
});

beforeEach(async () => {
  await world.db.empty();
  queue = createQueue({ pool: world.db.workers[0] });
  source = world.newSource();
  logged = [];
});

afterEach(async () => {
  await Promise.all(stops.splice(0).map((stop) => stop()));
});

/** For what ignores a signal: a test that fails before it opens the gate could not stop its worker. */
function openAtTheEnd(held: Gate): void {
  stops.push(() => {
    held.open();
    return Promise.resolve();
  });
}

interface StartOptions {
  readonly intervals?: Partial<typeof INTERVALS & { runMs: number; batchMs: number }>;
  readonly queue?: Partial<Queue>;
  readonly entities?: Partial<EntityService>;
  readonly source?: WatchedSource;
  readonly evaluatorFactory?: () => Evaluator;
}

/** A worker that is started now, and stopped at the end of the test. */
async function startWorker(options: StartOptions = {}) {
  const worker = createWorker({
    queue: { ...queue, ...WITHOUT_SCHEDULE, ...options.queue },
    appPool: world.db.app,
    sources: [(options.source ?? source).adapter],
    entities: { ...world.entities, ...options.entities },
    evaluatorFactory: options.evaluatorFactory ?? (() => createEvaluator()),
    logger: {
      emit: (record: unknown) => {
        logged.push(record);
      },
    },
    intervals: { ...INTERVALS, ...options.intervals },
  });
  let stopped: Promise<void> | undefined;
  const stop = () => (stopped ??= worker.stop());
  stops.push(stop);
  await worker.start();
  return { stop, health: () => worker.health() };
}

async function connected(options: ConnectOptions = {}) {
  const tenant = await world.newTenant();
  const github = await tenant.connect({
    mapping: mappingInput(REPOSITORY_BY_NAME),
    ...options,
  });
  const addRepository = (name: string, values: { description?: string } = {}) =>
    world.stub.addRepository(github.account, { name, ...values });
  return { tenant, github, addRepository };
}

const ENDED = ['succeeded', 'with_problems', 'failed', 'aborted'];

/** The run when it ended. */
async function ended(runId: string) {
  return vi.waitFor(async () => {
    const run = await world.db.runRow(runId);
    if (run === undefined) throw new Error('the run does not exist');
    expect(ENDED).toContain(run.state);
    return run;
  }, WAIT);
}

const eventually = (check: () => unknown): Promise<unknown> => vi.waitFor(check, WAIT);

/** What the webhook does after it stores an event. */
const wake = () => world.db.app.query(`select pg_notify($1, '')`, [WAKE_CHANNEL]);

async function leaseOf(table: 'run' | 'event', id: string): Promise<number> {
  const { rows } = await world.db.owner.query<{ lease_until: Date | null }>(
    table === 'run'
      ? 'select lease_until from integration_run where id = $1'
      : 'select lease_until from integration_event where id = $1',
    [id],
  );
  return rows[0]?.lease_until?.getTime() ?? 0;
}

/** Waits until a lease was made longer twice. */
async function renewedTwice(table: 'run' | 'event', id: string): Promise<void> {
  let last = await leaseOf(table, id);
  for (let times = 0; times < 2; times += 1) {
    await eventually(async () => {
      expect(await leaseOf(table, id)).toBeGreaterThan(last);
    });
    last = await leaseOf(table, id);
  }
}

describe('a run', () => {
  it('syncs the catalog, keeps the report and finishes', async () => {
    const { tenant, github, addRepository } = await connected();
    addRepository('api');
    addRepository('web');
    const runId = await github.queueRun();

    const { stop } = await startWorker();
    const run = await ended(runId);
    await stop();

    expect(run).toMatchObject({
      state: 'succeeded',
      reason: null,
      attempts: 1,
      problems: [],
      counts: { repository: { created: 2, failed: 0 } },
      lease_id: null,
    });
    expect(await tenant.identifiers(REPOSITORY)).toEqual(['api', 'web']);
    for (const event of await tenant.events()) {
      expect(event).toMatchObject({ actor_type: 'integration', actor_id: github.integrationId });
    }
    expect((await github.row()).state).toBe('active');
    expect(await github.runs()).toHaveLength(1);
    expect(logged).toEqual([]);
  });

  it('A run with problems: keeps them, with the reason', async () => {
    const { github, addRepository } = await connected({
      mapping: mappingInput(REPOSITORY_BY_NAME, {
        ...REPOSITORY_BY_NAME,
        title: '.name | keys',
        blueprint: `"${PULL_REQUEST}"`,
      }),
    });
    addRepository('api');

    await startWorker();
    const run = await ended(await github.queueRun());

    expect(run).toMatchObject({
      state: 'with_problems',
      problems: [
        { kind: 'repository', blueprint: PULL_REQUEST, reason: expect.any(String) as unknown },
      ],
    });
  });

  it('Too many deletions: deletes them only in the run whose administrator accepted it', async () => {
    const { tenant, github, addRepository } = await connected();
    for (let count = 0; count < 6; count += 1) addRepository(`repo-${String(count)}`);
    await startWorker();
    await ended(await github.queueRun());
    world.stub.world.repositories = world.stub.world.repositories.filter(
      ({ owner }) => owner.id !== github.account.id,
    );

    expect(await ended(await github.queueRun())).toMatchObject({
      state: 'with_problems',
      reason: 'too_many_deletions',
    });
    expect(await tenant.identifiers(REPOSITORY)).toHaveLength(6);

    expect(await ended(await github.queueRun({ acceptDeletions: true }))).toMatchObject({
      state: 'succeeded',
    });
    expect(await tenant.identifiers(REPOSITORY)).toEqual([]);
  });

  it('uses a new evaluator each time, and closes it, also when the run fails', async () => {
    const created: { closed: boolean }[] = [];
    const evaluatorFactory = (): Evaluator => {
      const evaluator = createEvaluator();
      const state = { closed: false };
      created.push(state);
      return {
        ...evaluator,
        close: async () => {
          state.closed = true;
          await evaluator.close();
        },
      };
    };
    const { github, addRepository } = await connected();
    addRepository('api');

    const { stop } = await startWorker({ evaluatorFactory });
    await ended(await github.queueRun());
    expect(created).toHaveLength(1);
    source.onPage = () => {
      throw new TypeError('unexpected');
    };
    await ended(await github.queueRun());
    expect(created).toHaveLength(2);
    await stop();

    expect(created).toEqual([{ closed: true }, { closed: true }]);
  });

  it('keeps its lease while the source makes it wait', async () => {
    const { github, addRepository } = await connected();
    addRepository('api');
    const wait = gate();
    source.onPage = (_page, signal) => wait.pass(signal);
    const runId = await github.queueRun();

    await startWorker({ intervals: { leaseMs: 900 } });
    await wait.reached;
    await renewedTwice('run', runId);
    expect(await createQueue({ pool: world.db.workers[1] }).takeRun({ leaseMs: 900 })).toBeNull();
    wait.open();

    expect(await ended(runId)).toMatchObject({ state: 'succeeded', attempts: 1 });
  });

  it('a mapping that does not parse any more: the run fails with a code', async () => {
    const { github } = await connected({ mapping: { resources: [{ kind: MARKER }] } });
    const { github: next } = await connected();

    await startWorker();
    const run = await ended(await github.queueRun());

    expect(run).toMatchObject({ state: 'failed', reason: 'mapping_invalid' });
    expect(source.pages).toEqual([]);
    expect(inspect([run, logged], { depth: null })).not.toContain(MARKER);
    expect((await github.row()).state).toBe('active');
    expect(await ended(await next.queueRun())).toMatchObject({ state: 'succeeded' });
  });

  it('a refused token puts the integration in needs_attention, and its entities stay', async () => {
    const { tenant, github, addRepository } = await connected();
    addRepository('api');
    await startWorker();
    await ended(await github.queueRun());
    world.stub.removeInstallation(github.installation.id);
    // The token of the first run is still good for the client, and not for GitHub.
    world.stub.revokeTokens();

    const run = await ended(await github.queueRun());

    expect(run).toMatchObject({ state: 'failed', reason: 'source_unauthorized' });
    await eventually(async () => {
      expect((await github.row()).state).toBe('needs_attention');
    });
    expect(await tenant.identifiers(REPOSITORY)).toEqual(['api']);
  });

  it('a source that is not available does not change the state', async () => {
    const { github } = await connected();
    const remove = world.stub.fail({
      path: /^\/installation\/repositories/,
      failure: { kind: 'status', status: 503 },
    });
    try {
      const { stop } = await startWorker();
      expect(await ended(await github.queueRun())).toMatchObject({
        state: 'failed',
        reason: 'source_unavailable',
      });
      await stop();
    } finally {
      remove();
    }
    expect((await github.row()).state).toBe('active');
    expect(await github.runs()).toHaveLength(1);
  });
});

describe('a mapping that changed during a run', () => {
  it('asks for another run, that uses the new one', async () => {
    const { tenant, github, addRepository } = await connected();
    addRepository('api', { description: 'Payments' });
    source.onPage = async () => {
      source.onPage = undefined;
      await github.remap({ ...REPOSITORY_BY_NAME, title: '.description' });
    };
    const runId = await github.queueRun();

    const { stop } = await startWorker();
    expect(await ended(runId)).toMatchObject({ state: 'succeeded' });
    const second = await vi.waitFor(async () => {
      const [, found] = await github.runs();
      if (found === undefined) throw new Error('there is no other run');
      return found;
    }, WAIT);
    expect(second).toMatchObject({ type: 'full', requested_by_type: 'system' });
    expect(await ended(second.id)).toMatchObject({ state: 'succeeded' });
    await stop();

    expect(await tenant.find(REPOSITORY, 'api')).toMatchObject({ title: 'Payments' });
    // The second one read the mapping as it is, so there is no reason for a third.
    expect(await github.runs()).toHaveLength(2);
  });
});

describe('the events', () => {
  it('A new pull request: its entity exists without waiting for the next full sync', async () => {
    const { tenant, github, addRepository } = await connected({
      mapping: GITHUB_DEFAULTS.mapping,
    });
    const repository = addRepository('api');
    const pull = world.stub.addPull(repository, { title: 'Add a cache' });
    // Only a notification can bring it before the end of the test.
    const { stop } = await startWorker({ intervals: { lookMs: NEVER_MS } });

    await world.receive(world.stub.repositoryEvent('created', repository));
    await world.receive(world.stub.pullRequestEvent('opened', repository, pull));
    await wake();

    await eventually(async () => {
      expect(await tenant.find(PULL_REQUEST, `${github.account.login}:api:pull:1`)).toMatchObject({
        title: 'Add a cache',
      });
    });
    await stop();
    expect(await github.runs()).toEqual([]);
  });

  it('an object that is gone: the full sync that it asks for runs now', async () => {
    const { tenant, github, addRepository } = await connected();
    const repository = addRepository('api');
    await startWorker({ intervals: { lookMs: NEVER_MS } });
    await github.queueRun();
    await wake();
    await eventually(async () => {
      expect(await tenant.identifiers(REPOSITORY)).toEqual(['api']);
    });
    await eventually(async () => {
      expect((await github.runs()).map(({ state }) => state)).toEqual(['succeeded']);
    });

    const event = world.stub.repositoryEvent('deleted', repository);
    world.stub.world.repositories = world.stub.world.repositories.filter(
      ({ id }) => id !== repository.id,
    );
    await world.receive(event);
    await wake();

    await eventually(async () => {
      expect(await tenant.identifiers(REPOSITORY)).toEqual([]);
    });
  });

  it('keeps the lease of a batch while the source makes it wait', async () => {
    const { tenant, addRepository } = await connected();
    const wait = gate();
    source.onRead = (_ref, signal) => wait.pass(signal);
    const id = await world.receive(world.stub.repositoryEvent('created', addRepository('api')));

    await startWorker({ intervals: { leaseMs: 900 } });
    await wait.reached;
    await renewedTwice('event', id);
    wait.open();

    await eventually(async () => {
      expect((await world.db.eventRow(id))?.processed_at).not.toBeNull();
    });
    expect((await world.db.eventRow(id))?.attempts).toBe(1);
    expect(await tenant.identifiers(REPOSITORY)).toEqual(['api']);
  });
});

describe('the loop', () => {
  it('one run at a time, and an event does not wait for it', async () => {
    const first = await connected();
    const second = await connected();
    const third = await connected();
    first.addRepository('api');
    const wait = gate();
    source.onPage = ({ externalId }, signal) =>
      externalId === first.github.externalId ? wait.pass(signal) : undefined;
    const running = await first.github.queueRun();
    const waiting = await second.github.queueRun();

    await startWorker();
    await wait.reached;
    await world.receive(world.stub.repositoryEvent('created', third.addRepository('web')));
    await eventually(async () => {
      expect(await third.tenant.identifiers(REPOSITORY)).toEqual(['web']);
    });

    expect(await world.db.runRow(running)).toMatchObject({ state: 'running' });
    expect(await world.db.runRow(waiting)).toMatchObject({ state: 'queued', attempts: 0 });
    wait.open();
    expect(await ended(waiting)).toMatchObject({ state: 'succeeded' });
  });

  it('one batch at a time, and a run does not wait for it', async () => {
    const first = await connected();
    const second = await connected();
    const third = await connected();
    const wait = gate();
    source.onRead = (_ref, signal) => wait.pass(signal);
    await world.receive(world.stub.repositoryEvent('created', first.addRepository('api')));

    await startWorker();
    await wait.reached;
    const waiting = await world.receive(
      world.stub.repositoryEvent('created', second.addRepository('web')),
    );
    expect(await ended(await third.github.queueRun())).toMatchObject({ state: 'succeeded' });

    expect((await world.db.eventRow(waiting))?.attempts).toBe(0);
    wait.open();
    await eventually(async () => {
      expect(await second.tenant.identifiers(REPOSITORY)).toEqual(['web']);
    });
  });

  it('Two organizations with the same names: each has its own', async () => {
    const one = await connected();
    const two = await connected();
    one.addRepository('api', { description: 'Of the first' });
    two.addRepository('api', { description: 'Of the second' });
    const runs = [await one.github.queueRun(), await two.github.queueRun()];

    await startWorker();
    for (const runId of runs) {
      expect(await ended(runId)).toMatchObject({ counts: { repository: { created: 1 } } });
    }

    for (const [{ tenant, github }, description] of [
      [one, 'Of the first'],
      [two, 'Of the second'],
    ] as const) {
      expect(await tenant.find(REPOSITORY, 'api')).toMatchObject({
        spec: { properties: { description } },
      });
      expect(await tenant.events()).toMatchObject([{ actor_id: github.integrationId }]);
    }
  });

  it('An organization that is being deleted: nothing is read and nothing is written', async () => {
    const { tenant, github, addRepository } = await connected();
    const next = await connected();
    const repository = addRepository('api');
    const runId = await github.queueRun();
    await world.receive(world.stub.repositoryEvent('created', repository));
    await world.db.deletionMarker(tenant.tenantId, 'pending');

    const { stop } = await startWorker();
    await ended(await next.github.queueRun());
    await stop();

    expect(source.read).toEqual([]);
    expect(source.pages.map(({ externalId }) => externalId)).not.toContain(github.externalId);
    expect(await tenant.events()).toEqual([]);
    expect(await world.db.runRow(runId)).toMatchObject({ state: 'queued' });
  });

  it('An organization whose deletion starts during its run: nothing more is written', async () => {
    const { tenant, github, addRepository } = await connected({ mapping: TWO_RESOURCES });
    addRepository('api');
    // Its first page is already here. It sees the deletion before the next one.
    source.onPage = () => world.db.deletionMarker(tenant.tenantId, 'pending');

    await startWorker();
    expect(await ended(await github.queueRun())).toMatchObject({ state: 'aborted' });

    expect(source.pages).toHaveLength(1);
    expect(await tenant.identifiers(PULL_REQUEST)).toEqual([]);
  });

  it('an integration that is disconnected during its run does not stop the next one', async () => {
    const { github, addRepository } = await connected();
    const next = await connected();
    addRepository('api');
    source.onPage = async ({ externalId }) => {
      if (externalId === github.externalId) await world.db.deleteIntegration(github);
    };
    await github.queueRun();

    await startWorker();

    expect(await ended(await next.github.queueRun())).toMatchObject({ state: 'succeeded' });
  });

  it('finds the work by itself when no notification arrives', async () => {
    const { github } = await connected();
    const { stop } = await startWorker({
      queue: { listen: () => Promise.resolve({ close: () => Promise.resolve() }) },
    });

    expect(await ended(await github.queueRun())).toMatchObject({ state: 'succeeded' });
    await stop();
  });

  it('a request wakes it', async () => {
    const { tenant, github } = await connected();
    await startWorker({ intervals: { lookMs: NEVER_MS } });

    const { runId } = await withTenantTransaction(
      world.db.app,
      { tenantId: tenant.tenantId },
      (client) => requestRun(client, { ...github, requestedBy: { type: 'user', id: 'admin-1' } }),
    );

    expect(await ended(runId)).toMatchObject({ state: 'succeeded' });
  });

  it('does all the work that waits, without waiting again between one and the next', async () => {
    const runs: string[] = [];
    for (let count = 0; count < 3; count += 1) {
      runs.push(await (await connected()).github.queueRun());
    }

    await startWorker({ intervals: { lookMs: NEVER_MS } });

    for (const runId of runs) expect(await ended(runId)).toMatchObject({ state: 'succeeded' });
  });

  it('creates the hourly runs and cleans, each at its interval', async () => {
    const { github } = await connected();
    let hourly = 0;
    let cleaned = 0;
    await startWorker({
      intervals: { hourlyMs: 60, cleanMs: 60 },
      queue: {
        requestHourly: async () => {
          hourly += 1;
          await queue.requestHourly();
        },
        clean: async () => {
          cleaned += 1;
          await queue.clean();
        },
      },
    });

    await eventually(() => {
      expect(Math.min(hourly, cleaned)).toBeGreaterThanOrEqual(3);
    });
    await eventually(async () => {
      expect((await github.runs()).map(({ state }) => state)).toEqual(['succeeded']);
    });
  });
});

describe('no tenant holds the worker (design D7, Q15)', () => {
  const MINUTE = 60_000;
  const LIMITED_MS = 50 * MINUTE;
  const slowly = () => new Promise((resolve) => setTimeout(resolve, 400));

  it('The limits of GitHub: the others go on meanwhile, and it continues after them', async () => {
    let passed = 0;
    const now = () => Date.now() + passed;
    queue = createQueue({ pool: world.db.workers[0], now: () => new Date(now()) });
    // A long wait does not end, as in the real one.
    source = world.newSource({
      now,
      sleep: (ms, signal) => (ms > 65_000 ? gate().pass(signal) : Promise.resolve()),
    });
    const limited = await connected();
    const other = await connected();
    const remain = (remaining: number) => {
      world.stub.setRateLimit(limited.github.installation.id, {
        remaining,
        reset: Math.floor((now() + LIMITED_MS) / 1000),
        retryAfter: null,
      });
    };
    remain(0);
    // Its work is the oldest, so the worker takes it first.
    const limitedRun = await limited.github.queueRun();
    const otherRun = await other.github.queueRun();
    const [limitedEvent, otherEvent] = [
      await world.receive(world.stub.repositoryEvent('created', limited.addRepository('api')), {
        at: new Date(Date.now() - 2000),
      }),
      await world.receive(world.stub.repositoryEvent('created', other.addRepository('web')), {
        at: new Date(Date.now() - 1000),
      }),
    ];

    await startWorker();

    expect(await ended(otherRun)).toMatchObject({ state: 'succeeded' });
    await eventually(async () => {
      expect((await world.db.eventRow(otherEvent))?.processed_at).not.toBeNull();
    });
    expect(await other.tenant.identifiers(REPOSITORY)).toEqual(['web']);
    const waits = { attempts: 0, not_before: expect.any(Date) as unknown };
    await eventually(async () => {
      const run = await world.db.runRow(limitedRun);
      const event = await world.db.eventRow(limitedEvent);
      expect(run).toMatchObject({ ...waits, state: 'queued', lease_id: null });
      expect(event).toMatchObject({ ...waits, processed_at: null });
      for (const row of [run, event]) {
        expect(row?.not_before.getTime()).toBeGreaterThan(Date.now() + LIMITED_MS - 2 * MINUTE);
      }
    });

    remain(5000);
    passed = LIMITED_MS + MINUTE;

    expect(await ended(limitedRun)).toMatchObject({ state: 'succeeded', attempts: 1 });
    await eventually(async () => {
      expect((await world.db.eventRow(limitedEvent))?.processed_at).not.toBeNull();
    });
    expect(await limited.tenant.identifiers(REPOSITORY)).toEqual(['api']);
    expect(await limited.github.runs()).toHaveLength(1);
    expect(logged).toEqual([]);
  });

  it('a run that already waited, and meets the limit again, ends', async () => {
    const { github } = await connected();
    source.onPage = () => {
      throw new SourceError('source_rate_limited', Date.now() + LIMITED_MS);
    };
    const runId = await world.db.run(github, {
      createdAt: new Date(Date.now() - LIMITED_MS),
      notBefore: new Date(Date.now() - 1000),
    });

    await startWorker();

    expect(await ended(runId)).toMatchObject({ state: 'failed', reason: 'source_rate_limited' });
    expect((await github.row()).state).toBe('active');
  });

  it('a run ends when its time is over', async () => {
    const { github, addRepository } = await connected({ mapping: TWO_RESOURCES });
    addRepository('api');
    source.onPage = slowly;

    await startWorker({ intervals: { runMs: 150 } });

    expect(await ended(await github.queueRun())).toMatchObject({
      state: 'failed',
      reason: 'sync_too_long',
    });
    expect(source.pages).toHaveLength(1);
  });

  it('a batch goes back for a minute when its time is over', async () => {
    const { addRepository } = await connected();
    source.onRead = slowly;
    await world.receive(world.stub.repositoryEvent('created', addRepository('api')), {
      at: new Date(Date.now() - 1000),
    });
    const last = await world.receive(world.stub.repositoryEvent('created', addRepository('web')));

    const { stop } = await startWorker({ intervals: { batchMs: 150 } });

    await eventually(async () => {
      const event = await world.db.eventRow(last);
      expect(event).toMatchObject({ attempts: 0, processed_at: null });
      expect(event?.not_before.getTime()).toBeGreaterThan(Date.now() + MINUTE / 2);
    });
    await stop();
    expect(source.read).toHaveLength(1);
  });
});

describe('an unexpected error', () => {
  /** The error and what a log can say of it. */
  function expectOnlyItsType(type: string): void {
    expect(logged.length).toBeGreaterThanOrEqual(1);
    const shown = inspect(logged, { depth: null, showHidden: true });
    expect(shown).toContain('integrations.internal_error');
    expect(shown).toContain(type);
    expect(shown).not.toContain(MARKER);
  }

  it('fails the run with a code, is logged with its type only, and the loop goes on', async () => {
    const { github } = await connected();
    const next = await connected();
    source.onPage = ({ externalId }) => {
      if (externalId === github.externalId) throw new RangeError(MARKER, { cause: MARKER });
    };

    await startWorker();
    expect(await ended(await github.queueRun())).toMatchObject({
      state: 'failed',
      reason: 'internal_error',
    });

    expectOnlyItsType('RangeError');
    expect(await ended(await next.github.queueRun())).toMatchObject({ state: 'succeeded' });
    expect((await github.row()).state).toBe('active');
  });

  it('of the database does not end the loop', async () => {
    const { tenant, github, addRepository } = await connected();
    const failed = new Set<string>();
    /** The first call of each one fails. */
    const once =
      <Args extends unknown[], Answer>(name: string, call: (...args: Args) => Promise<Answer>) =>
      (...args: Args): Promise<Answer> => {
        if (failed.has(name)) return call(...args);
        failed.add(name);
        return Promise.reject(new RangeError(MARKER));
      };

    await startWorker({
      intervals: { hourlyMs: 60, cleanMs: 60 },
      queue: {
        takeRun: once('takeRun', (options: Parameters<Queue['takeRun']>[0]) =>
          queue.takeRun(options),
        ),
        takeEvents: once('takeEvents', (options: Parameters<Queue['takeEvents']>[0]) =>
          queue.takeEvents(options),
        ),
        requestHourly: once('requestHourly', () => queue.requestHourly()),
        clean: once('clean', () => queue.clean()),
      },
    });
    await eventually(() => {
      expect([...failed].sort()).toEqual(['clean', 'requestHourly', 'takeEvents', 'takeRun']);
    });
    await world.receive(world.stub.repositoryEvent('created', addRepository('api')));

    // The hourly one.
    await eventually(async () => {
      expect((await github.runs()).map(({ state }) => state)).toEqual(['succeeded']);
    });
    await eventually(async () => {
      expect(await tenant.identifiers(REPOSITORY)).toEqual(['api']);
    });
    expectOnlyItsType('RangeError');
  });
});

describe('stopping', () => {
  /** An integration whose first page passes, and whose second resource waits. */
  async function inTheMiddle() {
    const { tenant, github, addRepository } = await connected({
      mapping: TWO_RESOURCES,
    });
    addRepository('api');
    const middle = gate();
    source.onPage = (_page, signal) =>
      source.pages.length % 2 === 0 ? middle.pass(signal) : undefined;
    return { tenant, github, middle, runId: await github.queueRun() };
  }

  it('in the middle of a run: it goes back to the queue, and another worker does it', async () => {
    const { tenant, middle, runId } = await inTheMiddle();
    const { stop } = await startWorker();
    await middle.reached;

    await stop();

    expect(await world.db.runRow(runId)).toMatchObject({
      state: 'queued',
      lease_id: null,
      finished_at: null,
      reason: null,
    });
    expect(await tenant.identifiers(REPOSITORY)).toEqual(['api']);
    expect(await tenant.identifiers(PULL_REQUEST)).toEqual([]);
    expect(logged).toEqual([]);

    await startWorker({ source: world.newSource() });
    expect(await ended(runId)).toMatchObject({ state: 'succeeded' });
    expect(await tenant.identifiers(PULL_REQUEST)).toEqual(['api']);
  });

  it('three times in a row does not fail the run', async () => {
    const { runId } = await inTheMiddle();
    for (let deploys = 0; deploys < 3; deploys += 1) {
      const middle = gate();
      source.onPage = (_page, signal) => middle.pass(signal);
      const { stop } = await startWorker();
      await middle.reached;
      await stop();
    }

    await startWorker({ source: world.newSource() });

    expect(await ended(runId)).toMatchObject({ state: 'succeeded' });
  });

  it('waits for the writes that are under way, and starts no other', async () => {
    const { tenant, github, addRepository } = await connected();
    // More than the four that are written at once (056 design D2).
    for (const name of ['api', 'web', 'docs', 'jobs', 'site', 'data']) addRepository(name);
    const write = gate();
    openAtTheEnd(write);
    let writes = 0;
    const runId = await github.queueRun();
    const { stop } = await startWorker({
      entities: {
        create: async (...args) => {
          writes += 1;
          await write.pass();
          return world.entities.create(...args);
        },
      },
    });
    await write.reached;

    let stopped = false;
    const stopping = stop().then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(stopped).toBe(false);
    write.open();
    await stopping;

    expect(writes).toBe(4);
    expect(await tenant.events()).toHaveLength(4);
    expect(await world.db.runRow(runId)).toMatchObject({ state: 'queued' });
  });

  it('in the middle of a batch: no event is lost', async () => {
    const { tenant, addRepository } = await connected();
    const wait = gate();
    source.onRead = (_ref, signal) => wait.pass(signal);
    const ids = [
      await world.receive(world.stub.repositoryEvent('created', addRepository('api'))),
      await world.receive(world.stub.repositoryEvent('created', addRepository('web'))),
    ];
    const { stop } = await startWorker();
    await wait.reached;

    await stop();
    expect(source.read).toHaveLength(1);
    expect(await tenant.events()).toEqual([]);
    for (const id of ids) expect((await world.db.eventRow(id))?.processed_at).toBeNull();

    // The lease that it had, or the wait of a new try, whichever the worker left.
    await world.db.owner.query(
      'update integration_event set lease_until = null, not_before = now()',
    );
    await startWorker({ source: world.newSource() });
    await eventually(async () => {
      expect(await tenant.identifiers(REPOSITORY)).toEqual(['api', 'web']);
    });
  });

  it('takes nothing more, and gives its connections back', async () => {
    const { github } = await connected();
    const name = `worker-${randomUUID()}`;
    const pool = await world.db.workerPoolNamed(name);
    let calls = 0;
    const own = createQueue({ pool });
    const { stop } = await startWorker({
      intervals: { hourlyMs: 30, cleanMs: 30 },
      queue: {
        ...own,
        takeRun: (...args) => {
          calls += 1;
          return own.takeRun(...args);
        },
      },
    });
    await eventually(() => {
      expect(calls).toBeGreaterThanOrEqual(2);
    });
    await stop();
    const before = calls;
    await world.db.owner.query('delete from integration_run');
    const runId = await github.queueRun();
    await wake();
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(calls).toBe(before);
    expect(await world.db.runRow(runId)).toMatchObject({ state: 'queued', attempts: 0 });
    // A listener that stayed open would hold one.
    expect(pool.totalCount - pool.idleCount).toBe(0);
  });
});

describe('its health', () => {
  it('is good while it works, also with nothing to do', async () => {
    const { health } = await startWorker();

    expect(health()).toBe(true);
  });

  it('is bad when the loop does not turn any more', async () => {
    const stuck = gate();
    openAtTheEnd(stuck);
    const { health } = await startWorker({
      intervals: { stalledMs: 500 },
      queue: {
        // As when the database never answers. The test lets it go, so that the worker can stop.
        takeRun: async () => {
          await stuck.pass();
          return null;
        },
      },
    });
    await stuck.reached;
    await eventually(() => {
      expect(health()).toBe(false);
    });
    stuck.open();
    await eventually(() => {
      expect(health()).toBe(true);
    });
  });

  it('is good during a run that waits for the source longer than that', async () => {
    const { github, addRepository } = await connected();
    addRepository('api');
    const wait = gate();
    source.onPage = (_page, signal) => wait.pass(signal);
    const runId = await github.queueRun();
    const stalledMs = 800;
    // Longer than a pause of a busy machine, and renewed before the worker looks stuck.
    const { health } = await startWorker({ intervals: { leaseMs: 1500, stalledMs } });
    await wait.reached;
    const since = Date.now();

    await eventually(() => {
      expect(Date.now() - since).toBeGreaterThan(stalledMs * 2);
    });
    // Its lease is still renewed, so it is not stuck.
    await eventually(() => {
      expect(health()).toBe(true);
    });
    wait.open();
    expect(await ended(runId)).toMatchObject({ state: 'succeeded' });
  });
});
