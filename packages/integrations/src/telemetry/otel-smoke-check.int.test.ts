/**
 * `otel-smoke-check` of `@tayzu/integrations` (task 9.2 of 004-integrations-sdk-core): what the worker
 * emits is what `./contract.ts` declares, and no text of a tenant is in it (design, "Observability
 * contract"; the outcomes and the logs of the webhook are tested in `apps/api`, where it is).
 *
 * Everything goes through `createWorker`, with the real queue, catalog, Cerbos and mapping, and the
 * stub of GitHub. Each test has its own tenants and starts with nothing exported.
 */
import {
  expectOnlyDeclared,
  exportedNames,
  exportedText,
  harness,
  logs,
  points,
  spans,
  sumBy,
} from './__fixtures__/exported.js';

import { randomBytes } from 'node:crypto';

import { createBlueprintService } from '@tayzu/catalog';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ADMIN_PRINCIPAL,
  authz,
} from '../../../catalog/src/service/__fixtures__/authz-test-helpers.js';
import { GITHUB_DEFAULTS } from '../adapters/github/defaults.js';
import { SourceError } from '../adapters/types.js';
import { mappingInput, MARKER } from '../mapping/__fixtures__/mapping.js';
import { createEvaluator } from '../mapping/evaluator.js';
import { minutes } from '../queue/__fixtures__/queue-database.js';
import { createQueue, type Queue } from '../queue/queue.js';
import { createIntegrationService } from '../service/integrations.js';
import {
  openLiveWorld,
  PULL_REQUEST,
  REPOSITORY,
  REPOSITORY_BY_NAME,
  TEAM,
  type ConnectOptions,
  type LiveIntegration,
  type LiveWorld,
  type WatchedSource,
} from '../sync/__fixtures__/live-world.js';
import { createWorker } from '../worker/worker.js';
import { ENTITY_RESULTS, LOG_EVENTS, METRICS, SPANS } from './contract.js';

const RUNS = 'tayzu.integrations.runs';
const ENTITIES = 'tayzu.integrations.entities';
const EVENTS = 'tayzu.integrations.events';
const REQUESTS = 'tayzu.integrations.source.requests';
const QUEUE_AGE = 'tayzu.integrations.queue.age';
const OUTCOME = 'tayzu.integration.outcome';
const RESULT = 'tayzu.integration.result';
const STATUS_CLASS = 'tayzu.integration.status_class';

const NEVER_MS = 3_600_000;
const WAIT = { timeout: 15_000, interval: 20 };
const REPOSITORY_LIST = /^\/installation\/repositories/;
const ENDED = ['succeeded', 'with_problems', 'failed', 'aborted'];

let world: LiveWorld;
let source: WatchedSource;
const cleanups: (() => unknown)[] = [];

beforeAll(async () => {
  world = await openLiveWorld();
}, 120_000);
afterAll(async () => {
  await world.close();
});
beforeEach(async () => {
  await world.db.empty();
  source = world.newSource();
  world.stub.clearRequests();
  await harness().reset();
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A worker with its own logger, that asks for no run by itself. It stops at the end of the test. */
async function startWorker(own: Partial<Queue> = {}): Promise<() => Promise<void>> {
  const queue = createQueue({ pool: world.db.workers[0] });
  const worker = createWorker({
    queue: {
      ...queue,
      requestHourly: () => Promise.resolve(),
      clean: () => Promise.resolve(),
      ...own,
    },
    appPool: world.db.app,
    sources: [source.adapter],
    entities: world.entities,
    evaluatorFactory: () => createEvaluator(),
    intervals: { lookMs: 40, hourlyMs: NEVER_MS, cleanMs: NEVER_MS },
  });
  const stop = () => worker.stop();
  cleanups.push(stop);
  await worker.start();
  return stop;
}

async function connected(options: ConnectOptions = {}) {
  const tenant = await world.newTenant();
  const github = await tenant.connect({ mapping: mappingInput(REPOSITORY_BY_NAME), ...options });
  return { tenant, github };
}

const failRequests = (path: RegExp, status: number, message = 'Unavailable'): void => {
  cleanups.push(world.stub.fail({ path, failure: { kind: 'status', status, message } }));
};

const ago = (count: number): Date => new Date(Date.now() - minutes(count));

/** The queue of the worker of another process, as it was at `at`. */
const otherQueue = (at: Date): Queue => createQueue({ pool: world.db.workers[1], now: () => at });

/** A run that two workers took, one after the other, and neither ended. Both leases are over. */
async function runThatDiedTwice(github: LiveIntegration): Promise<string> {
  const id = await world.db.run(github, { createdAt: ago(20) });
  for (const at of [ago(15), ago(10)]) {
    expect((await otherQueue(at).takeRun({ leaseMs: minutes(1) }))?.id).toBe(id);
  }
  return id;
}

const eventually = (check: () => unknown): Promise<unknown> => vi.waitFor(check, WAIT);

/** Asks for a run, and gives it when it ended. */
async function synced(github: LiveIntegration) {
  const id = await github.queueRun();
  return vi.waitFor(async () => {
    const run = await world.db.runRow(id);
    if (run === undefined || !ENDED.includes(run.state)) throw new Error('the run did not end');
    return run;
  }, WAIT);
}

/** The worker left the event: it is done, or it waits for another try. */
const settled = (id: string): Promise<unknown> =>
  eventually(async () => {
    const event = await world.db.eventRow(id);
    expect(event?.attempts).toBe(1);
    expect(event?.processed_at !== null || event.not_before > new Date()).toBe(true);
  });

/** An organization with a repository, a pull request and a team, and their default mapping. */
async function organization() {
  const { tenant, github } = await connected({ mapping: GITHUB_DEFAULTS.mapping });
  const repository = world.stub.addRepository(github.account, { name: 'api' });
  const pull = world.stub.addPull(repository, { title: 'Add a cache' });
  world.stub.addTeam(github.account, { name: 'Core' });
  return { tenant, github, repository, pull };
}

/** Six entities, more than half of what it created, that the source does not have any more. */
async function tooManyDeletions(github: LiveIntegration) {
  for (let count = 0; count < 6; count += 1) {
    world.stub.addRepository(github.account, { name: `repo-${String(count)}` });
  }
  expect((await synced(github)).state).toBe('succeeded');
  const { repositories } = world.stub.world;
  world.stub.world.repositories = repositories.filter(({ owner }) => owner !== github.account);
}

const runSpan = (github: LiveIntegration, outcome: string) => ({
  'tayzu.tenant.id': github.tenantId,
  'tayzu.integration.kind': 'github',
  'tayzu.integration.run.type': 'full',
  [OUTCOME]: outcome,
});

const problem = (github: LiveIntegration, reason: string) => ({
  'tayzu.tenant.id': github.tenantId,
  'tayzu.integration.kind': 'github',
  'tayzu.integration.reason': reason,
});

describe('what the worker emits is what the contract declares (9.2)', () => {
  it('a full sync', async () => {
    const { github } = await organization();
    const stop = await startWorker();
    const since = performance.now();
    expect((await synced(github)).state).toBe('succeeded');
    await stop();
    const seconds = (performance.now() - since) / 1000;

    expect(spans('integrations.run')).toEqual([runSpan(github, 'succeeded')]);
    const resources = spans('integrations.resource');
    expect(resources.map((one) => one['tayzu.integration.object_kind'])).toEqual([
      'repository',
      'pull-request',
      'team',
    ]);
    expect(new Set(resources.map((one) => one[OUTCOME])).size).toBe(1);

    expect(await sumBy(RUNS, OUTCOME)).toEqual({ succeeded: 1 });
    expect(await sumBy(ENTITIES, RESULT)).toEqual({ created: 3 });
    const [duration, ...others] = await points('tayzu.integrations.run.duration');
    expect(others).toEqual([]);
    const { count, sum } = duration?.value as { count: number; sum: number };
    expect(count).toBe(1);
    // Seconds, not milliseconds.
    expect(sum).toBeGreaterThan(0);
    expect(sum).toBeLessThanOrEqual(seconds);
    // Every request, also the one for the token.
    expect(await sumBy(REQUESTS, STATUS_CLASS)).toEqual({ '2xx': world.stub.requests.length });
    expect((await exportedNames()).logs).toEqual([]);
    await expectOnlyDeclared();
  });

  it('a second sync counts what changed, what did not and what went', async () => {
    const { github } = await connected();
    const { account } = github;
    const changes = world.stub.addRepository(account, { name: 'changes', description: 'Before' });
    world.stub.addRepository(account, { name: 'stays' });
    const goes = world.stub.addRepository(account, { name: 'goes' });
    await startWorker();
    expect((await synced(github)).state).toBe('succeeded');
    await eventually(async () => {
      expect(await sumBy(RUNS, OUTCOME)).toEqual({ succeeded: 1 });
    });
    await harness().reset();

    changes.description = 'After';
    const { repositories } = world.stub.world;
    world.stub.world.repositories = repositories.filter((repository) => repository !== goes);
    expect((await synced(github)).state).toBe('succeeded');

    await eventually(async () => {
      expect(await sumBy(ENTITIES, RESULT)).toEqual({ updated: 1, unchanged: 1, deleted: 1 });
    });
    await expectOnlyDeclared();
  });

  it('a run that fails', async () => {
    const { github } = await connected();
    failRequests(REPOSITORY_LIST, 503);
    const stop = await startWorker();
    expect(await synced(github)).toMatchObject({ state: 'failed', reason: 'source_unavailable' });
    await stop();

    expect(spans('integrations.run')).toEqual([runSpan(github, 'failed')]);
    expect(spans('integrations.resource')).toHaveLength(1);
    expect(await sumBy(RUNS, OUTCOME)).toEqual({ failed: 1 });
    expect(logs('integrations.run_failed')).toEqual([problem(github, 'source_unavailable')]);
    // Each try is a request.
    const refused = world.stub.countRequests('GET', REPOSITORY_LIST);
    expect(await sumBy(REQUESTS, STATUS_CLASS)).toEqual({
      '2xx': world.stub.requests.length - refused,
      '5xx': refused,
    });
    await expectOnlyDeclared();
  });

  it('a resource that fails has another outcome than one that does not', async () => {
    const { github } = await organization();
    failRequests(/\/teams(?:\?|$)/, 503);
    const stop = await startWorker();
    expect((await synced(github)).state).toBe('with_problems');
    await stop();

    const outcomes = Object.fromEntries(
      spans('integrations.resource').map((one) => [
        String(one['tayzu.integration.object_kind']),
        one[OUTCOME],
      ]),
    );
    expect(Object.keys(outcomes).sort()).toEqual(['pull-request', 'repository', 'team']);
    expect(outcomes['pull-request']).toBe(outcomes['repository']);
    expect(outcomes['team']).not.toBe(outcomes['repository']);
    // A doubtful read deletes nothing, and the run did not fail.
    expect(logs('integrations.reconciliation_skipped')).toEqual([
      problem(github, 'source_unavailable'),
    ]);
    expect(logs('integrations.run_failed')).toEqual([]);
    await expectOnlyDeclared();
  });

  it('a mapping that is not valid any more', async () => {
    const { github } = await connected({ mapping: { resources: [{ kind: MARKER }] } });
    const stop = await startWorker();
    expect((await synced(github)).state).toBe('failed');
    await stop();

    expect(spans('integrations.run')).toEqual([runSpan(github, 'failed')]);
    expect(await sumBy(RUNS, OUTCOME)).toEqual({ failed: 1 });
    expect(logs('integrations.run_failed')).toEqual([problem(github, 'mapping_invalid')]);
    expect(await exportedText()).not.toContain(MARKER);
    await expectOnlyDeclared();
  });

  it('a run that skips its deletions: what it held is not a result of the entities', async () => {
    const { github } = await connected();
    const stop = await startWorker();
    await tooManyDeletions(github);
    const run = await synced(github);
    await stop();

    expect(run).toMatchObject({
      reason: 'too_many_deletions',
      counts: { repository: { held: 6 } },
    });
    expect(await sumBy(RUNS, OUTCOME)).toEqual({ succeeded: 1, with_problems: 1 });
    expect(await sumBy(ENTITIES, RESULT)).toEqual({ created: 6 });
    // Not even with a zero.
    for (const { attributes } of await points(ENTITIES)) {
      expect(ENTITY_RESULTS).toContain(attributes[RESULT]);
    }
    expect(logs('integrations.reconciliation_skipped')).toEqual([
      problem(github, 'too_many_deletions'),
    ]);
    expect(logs('integrations.run_failed')).toEqual([]);
    await expectOnlyDeclared();
  });

  it('the events: one that is done and one that fails', async () => {
    const { tenant, github, repository, pull } = await organization();
    failRequests(/\/pulls\//, 503);
    const stop = await startWorker();
    await settled(await world.receive(world.stub.repositoryEvent('created', repository)));
    await settled(await world.receive(world.stub.pullRequestEvent('opened', repository, pull)));
    await stop();
    expect(await tenant.identifiers(REPOSITORY)).toHaveLength(1);

    const [done, failed, ...others] = spans('integrations.event');
    expect(others).toEqual([]);
    for (const [event, type] of [
      [done, 'repository'],
      [failed, 'pull_request'],
    ] as const) {
      expect(event).toMatchObject({
        'tayzu.tenant.id': github.tenantId,
        'tayzu.integration.kind': 'github',
        'tayzu.integration.event_type': type,
      });
    }
    expect(failed?.[OUTCOME]).not.toBe(done?.[OUTCOME]);
    expect(await sumBy(EVENTS, OUTCOME)).toEqual({
      [String(done?.[OUTCOME])]: 1,
      [String(failed?.[OUTCOME])]: 1,
    });
    // No run, so nothing of a run.
    expect(await points(RUNS)).toEqual([]);
    await expectOnlyDeclared();
  });

  it('a run and an event that go back for the limit of the source', async () => {
    const { github } = await connected();
    const repository = world.stub.addRepository(github.account, { name: 'api' });
    const until = new Date(Date.now() + minutes(50));
    source.onPage = source.onRead = () => {
      throw new SourceError('source_rate_limited', until.getTime());
    };
    const eventId = await world.receive(world.stub.repositoryEvent('created', repository));
    const runId = await github.queueRun();
    const stop = await startWorker();
    await eventually(async () => {
      expect(await world.db.runRow(runId)).toMatchObject({ state: 'queued', not_before: until });
      expect(await world.db.eventRow(eventId)).toMatchObject({ not_before: until });
    });
    await stop();

    expect(spans('integrations.event')).toMatchObject([{ [OUTCOME]: 'postponed' }]);
    expect(await sumBy(EVENTS, OUTCOME)).toEqual({ postponed: 1 });
    // The run did not end, so it is only in its span.
    expect(spans('integrations.run')).toEqual([runSpan(github, 'interrupted')]);
    expect(await points(RUNS)).toEqual([]);
    expect(await points('tayzu.integrations.run.duration')).toEqual([]);
    expect((await exportedNames()).logs).toEqual([]);
    await expectOnlyDeclared();
  });

  it('an unexpected error', async () => {
    const { github } = await connected();
    source.onPage = () => {
      throw new RangeError(MARKER);
    };
    const stop = await startWorker();
    expect(await synced(github)).toMatchObject({ state: 'failed', reason: 'internal_error' });
    await stop();

    expect(logs('integrations.internal_error')).toEqual([{ 'exception.type': 'RangeError' }]);
    expect(logs('integrations.run_failed')).toEqual([problem(github, 'internal_error')]);
    expect(spans('integrations.run')).toEqual([runSpan(github, 'failed')]);
    expect(await sumBy(RUNS, OUTCOME)).toEqual({ failed: 1 });
    expect(await exportedText()).not.toContain(MARKER);
    await expectOnlyDeclared();
  });

  it('A run that ends the worker: the one that finds it counts it and logs it, once', async () => {
    const { github } = await connected();
    const { github: healthy } = await connected();
    const runId = await runThatDiedTwice(github);
    const stop = await startWorker();
    await eventually(async () => {
      expect(await world.db.runRow(runId)).toMatchObject({
        state: 'failed',
        reason: 'worker_died',
        attempts: 2,
      });
    });
    // It looks again, and the run that failed is not there any more.
    expect((await synced(healthy)).state).toBe('succeeded');
    await stop();

    expect(await sumBy(RUNS, OUTCOME)).toEqual({ failed: 1, succeeded: 1 });
    expect(logs('integrations.run_failed')).toEqual([problem(github, 'worker_died')]);
    expect(logs('integrations.internal_error')).toEqual([]);
    await expectOnlyDeclared();
  });

  it('two runs that ended their workers: each one with its own tenant', async () => {
    const { github: one } = await connected();
    const { github: two } = await connected();
    const runIds = [await runThatDiedTwice(one), await runThatDiedTwice(two)];
    const stop = await startWorker();
    await eventually(async () => {
      for (const id of runIds) expect((await world.db.runRow(id))?.state).toBe('failed');
    });
    await stop();

    expect(await sumBy(RUNS, OUTCOME)).toEqual({ failed: 2 });
    const failures = logs('integrations.run_failed');
    expect(failures).toHaveLength(2);
    expect(failures).toEqual(
      expect.arrayContaining([problem(one, 'worker_died'), problem(two, 'worker_died')]),
    );
    await expectOnlyDeclared();
  });

  it('all of it together: every signal of the worker, and no other', async () => {
    const { github } = await connected();
    await startWorker();
    await tooManyDeletions(github);
    expect((await synced(github)).reason).toBe('too_many_deletions');
    const repository = world.stub.addRepository(github.account, { name: 'api' });
    await settled(await world.receive(world.stub.repositoryEvent('created', repository)));
    source.onPage = () => {
      throw new RangeError('unexpected');
    };
    expect((await synced(github)).state).toBe('failed');

    await eventually(async () => {
      expect(await exportedNames()).toEqual({
        spans: SPANS.filter(({ kind }) => kind === 'worker')
          .map(({ name }) => name)
          .sort(),
        metrics: METRICS.map(({ name }) => name).sort(),
        // The others are of the operations and of the webhook.
        logs: LOG_EVENTS.map(({ name }) => name)
          .filter((name) => !/^catalog\.|webhook/.test(name))
          .sort(),
      });
    });
    await expectOnlyDeclared();
  });
});

describe('what accepting the deletions emits (design D9, Q14)', () => {
  it('the span of the operation, and one security event', async () => {
    const { github } = await connected();
    const { tenantId, integrationId: integration } = github;
    const operations = createIntegrationService({
      pool: world.db.app,
      authz,
      blueprints: createBlueprintService({ pool: world.db.app, authz }),
      evaluator: world.evaluator,
      stateKey: randomBytes(32),
      sources: { github: { objectKinds: [], defaults: GITHUB_DEFAULTS, connection: null } },
    });
    const actor = { type: 'user', id: 'u-admin' };
    await harness().reset();

    await operations.acceptDeletions(
      { tenantId, actor, principal: ADMIN_PRINCIPAL },
      { integration },
    );

    expect(await exportedNames()).toEqual({
      spans: ['integrations.acceptDeletions'],
      metrics: [],
      logs: ['catalog.security.integration_deletions_accepted'],
    });
    expect(logs('catalog.security.integration_deletions_accepted')).toEqual([
      { 'tayzu.tenant.id': tenantId, 'tayzu.actor.type': 'user', 'tayzu.actor.id': 'u-admin' },
    ]);
    await expectOnlyDeclared();
  });
});

describe('the age of the queue (9.2)', () => {
  /** Nothing is taken, so what waits stays as the test left it. */
  const TAKES_NOTHING = {
    takeRun: () => Promise.resolve(null),
    takeEvents: () => Promise.resolve(null),
  };

  /** The last age, in seconds, of `runs` and of `events`. */
  async function ages(): Promise<Record<string, unknown>> {
    return Object.fromEntries(
      (await points(QUEUE_AGE)).map(({ attributes, value }) => [
        String(attributes['tayzu.integration.queue']),
        value,
      ]),
    );
  }

  /** What the gauge says in the end: these minutes, and the time that the test took. */
  const expectMinutes = (expected: { readonly runs: number; readonly events: number }) =>
    eventually(async () => {
      const found = await ages();
      expect(Object.keys(found).sort()).toEqual(['events', 'runs']);
      for (const [queue, count] of Object.entries(expected)) {
        expect(found[queue], queue).toBeGreaterThanOrEqual(count * 60);
        expect(found[queue], queue).toBeLessThan(count * 60 + (count === 0 ? 0.001 : 60));
      }
    });

  it('is 0 for both when nothing waits', async () => {
    await startWorker(TAKES_NOTHING);

    await expectMinutes({ runs: 0, events: 0 });
    await expectOnlyDeclared();
  });

  it('is that of the oldest one, each queue its own', async () => {
    const { db } = world;
    const [one, two] = [await db.integration(), await db.integration()];
    await db.run(one, { createdAt: ago(3) });
    await db.run(two, { createdAt: ago(10) });
    await db.event(one.externalId, { receivedAt: ago(20) });
    await db.event(two.externalId, { receivedAt: ago(5) });
    await startWorker(TAKES_NOTHING);

    await expectMinutes({ runs: 10, events: 20 });
    await expectOnlyDeclared();
  });

  it('never counts what is for later', async () => {
    const { db } = world;
    const [one, two] = [await db.integration(), await db.integration()];
    await db.run(one, { createdAt: ago(120), notBefore: ago(-30) });
    await db.run(two, { createdAt: ago(2) });
    const later = await db.event(one.externalId, { receivedAt: ago(120) });
    // As after a try that failed.
    await db.owner.query(
      'update integration_event set attempts = 3, not_before = $2 where id = $1',
      [later, ago(-8)],
    );
    await db.event(two.externalId, { receivedAt: ago(4) });
    await startWorker(TAKES_NOTHING);

    await expectMinutes({ runs: 2, events: 4 });
  });

  it('never counts what ended, or what no worker takes', async () => {
    const { db } = world;
    const [active, suspended, deleted] = [
      await db.integration(),
      await db.integration({ state: 'suspended' }),
      await db.integration(),
    ];
    await db.deletionMarker(deleted.tenantId, 'pending');
    await db.run(suspended, { createdAt: ago(90) });
    await db.run(deleted, { createdAt: ago(90) });
    await db.run(active, { state: 'succeeded', createdAt: ago(90), finishedAt: ago(89) });
    await db.run(active, { createdAt: ago(2) });
    await db.event(deleted.externalId, { receivedAt: ago(90) });
    // Anybody can install the App, and no tenant has that installation.
    await db.event('installation-of-nobody', { receivedAt: ago(50) });
    await db.event(active.externalId, { receivedAt: ago(90), processedAt: ago(89) });
    await db.event(active.externalId, { receivedAt: ago(4) });
    await startWorker(TAKES_NOTHING);

    await expectMinutes({ runs: 2, events: 4 });
  });

  /** A run and an event that waited for long, and that another worker took at `at`. */
  async function takenAt(at: Date, leaseMs: number): Promise<void> {
    const target = await world.db.integration();
    const runId = await world.db.run(target, { createdAt: ago(90) });
    const eventId = await world.db.event(target.externalId, { receivedAt: ago(90) });
    const queue = otherQueue(at);
    expect((await queue.takeRun({ leaseMs }))?.id).toBe(runId);
    const batch = await queue.takeEvents({ leaseMs, limit: 1 });
    expect(batch?.events.map(({ id }) => id)).toEqual([eventId]);
  }

  it('counts from the end of a lease that was lost', async () => {
    await takenAt(ago(13), minutes(10));
    await startWorker(TAKES_NOTHING);

    await expectMinutes({ runs: 3, events: 3 });
  });

  it('never counts what a worker has', async () => {
    await takenAt(ago(5), minutes(10));
    await startWorker(TAKES_NOTHING);

    await expectMinutes({ runs: 0, events: 0 });
  });

  it('has no point when its query fails, and the rest goes on', async () => {
    const { github } = await connected();
    world.stub.addRepository(github.account, { name: 'api' });
    const stop = await startWorker({ ages: () => Promise.reject(new RangeError(MARKER)) });
    expect((await synced(github)).state).toBe('succeeded');

    await eventually(async () => {
      expect((await exportedNames()).metrics).toEqual(
        METRICS.map(({ name }) => name)
          .filter((name) => name !== QUEUE_AGE && name !== EVENTS)
          .sort(),
      );
    });
    const errors = logs('integrations.internal_error');
    expect(errors.length).toBeGreaterThan(0);
    for (const attributes of errors) expect(attributes).toEqual({ 'exception.type': 'RangeError' });

    expect((await synced(github)).state).toBe('succeeded');
    await stop();
    expect(await sumBy(RUNS, OUTCOME)).toEqual({ succeeded: 2 });
    expect(await points(QUEUE_AGE)).toEqual([]);
    expect(await exportedText()).not.toContain(MARKER);
    await expectOnlyDeclared();
  });

  it('goes back to 0 when the work is done', async () => {
    const { github } = await connected();
    const runId = await world.db.run(github, { createdAt: ago(10) });
    await startWorker();
    await eventually(async () => {
      expect((await world.db.runRow(runId))?.state).toBe('succeeded');
    });

    await expectMinutes({ runs: 0, events: 0 });
  });
});

describe('no value of a tenant reaches a signal (9.2)', () => {
  /** One for each free text, so a failure says which one it was. */
  const mark = (name: string): string => `${MARKER}-${name}`;

  it('a full sync, its problems, the events and the errors of the source', async () => {
    const { tenant, github } = await connected({
      mapping: mappingInput(
        {
          ...REPOSITORY_BY_NAME,
          identifier: '.full_name',
          title: `(.name + " ${mark('expression')}")`,
          relations: {},
        },
        {
          kind: 'pull-request',
          identifier: '.head.ref',
          title: '.title',
          blueprint: `"${PULL_REQUEST}"`,
          properties: { state: '.state', author: '.user.login' },
          relations: { repository: `"${mark('target')}"` },
        },
        {
          kind: 'team',
          identifier: '.slug',
          title: `error("${mark('failure')}")`,
          blueprint: `"${TEAM}"`,
        },
      ),
    });
    const { account, installation } = github;
    const repository = world.stub.addRepository(account, {
      name: mark('repository'),
      description: mark('description'),
      topics: [mark('topic')],
    });
    const pull = world.stub.addPull(repository, {
      title: mark('title'),
      author: mark('author'),
      headRef: mark('branch'),
    });
    world.stub.addTeam(account, { name: mark('team'), description: mark('about') });

    await startWorker();
    expect((await synced(github)).state).toBe('with_problems');
    await settled(await world.receive(world.stub.repositoryEvent('edited', repository)));
    await settled(await world.receive(world.stub.pullRequestEvent('edited', repository, pull)));
    // What the source says when it refuses, and an error that has the text in its message.
    failRequests(REPOSITORY_LIST, 500, mark('refusal'));
    expect((await synced(github)).reason).toBe('source_unavailable');
    source.onRead = () => {
      throw new TypeError(mark('message'), { cause: mark('cause') });
    };
    await settled(await world.receive(world.stub.repositoryEvent('edited', repository)));
    await eventually(() => {
      expect(logs('integrations.internal_error')).toHaveLength(1);
    });

    // It did write them, and the catalog says which entity it was.
    const identifier = `${account.login}/${mark('repository')}`;
    expect(await tenant.find(REPOSITORY, identifier)).toMatchObject({
      title: expect.stringContaining(mark('expression')) as unknown,
    });
    expect(await exportedText({ all: true })).toContain(identifier);

    const text = await exportedText();
    expect([...new Set(text.match(new RegExp(`${MARKER}[\\w-]*`, 'g')) ?? [])]).toEqual([]);
    expect(text).not.toContain(account.login);
    // Not as a part of another number.
    expect(text).not.toMatch(new RegExp(`(?<![\\d.])${String(installation.id)}(?!\\d)`));
    await expectOnlyDeclared();
  });
});
