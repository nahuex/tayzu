/**
 * Integration tests of tasks 8.2 to 8.5 of 004-integrations-sdk-core (design D6 to D8): a batch of
 * live events, from what the webhook stored to the catalog. The scenarios are of
 * `specs/integrations/spec.md`.
 */
import type { EntityService } from '@tayzu/catalog';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SourceError } from '../adapters/types.js';
import { mappingInput, type ResourceParts } from '../mapping/__fixtures__/mapping.js';
import type { Evaluator } from '../mapping/evaluator.js';
import { MappingError } from '../mapping/mapping-error.js';
import {
  after,
  before,
  type Clock,
  clockAt,
  minutes,
} from '../queue/__fixtures__/queue-database.js';
import { createQueue, type EventBatch } from '../queue/queue.js';
import {
  gate,
  openLiveWorld,
  PULL_BY_NUMBER,
  PULL_REQUEST,
  REPOSITORY,
  REPOSITORY_BY_NAME,
  TEAM,
  type ConnectOptions,
  type LiveIntegration,
  type LiveWorld,
  type WatchedSource,
} from './__fixtures__/live-world.js';
import { runFullSync } from './full-sync.js';
import { processEvents } from './process-events.js';

const LEASE_MS = minutes(2);
const LEASE = { leaseMs: LEASE_MS };
const BATCH = { leaseMs: LEASE_MS, limit: 50 };
/** Longer than the longest wait of an event that failed. */
const LONG_WAIT_MS = minutes(40);

type Queue = ReturnType<typeof createQueue>;

let world: LiveWorld;
let clock: Clock;
let queue: Queue;
let source: WatchedSource;

beforeAll(async () => {
  world = await openLiveWorld();
}, 120_000);

afterAll(async () => {
  await world.close();
});

beforeEach(async () => {
  await world.db.empty();
  clock = clockAt(new Date());
  queue = createQueue({ pool: world.db.workers[0], now: clock.now });
  source = world.newSource();
});

type Event = Parameters<LiveWorld['receive']>[0];

/** Stores these events, the first one as the oldest. Returns their ids. */
async function receive(...events: readonly Event[]): Promise<string[]> {
  const ids: string[] = [];
  for (const [index, event] of events.entries()) {
    ids.push(await world.receive(event, { at: before(clock.at, events.length - index) }));
  }
  return ids;
}

async function take(options = BATCH): Promise<EventBatch> {
  const batch = await queue.takeEvents(options);
  if (batch === null) throw new Error('no event was taken');
  return batch;
}

interface ProcessOptions {
  readonly evaluator?: Pick<Evaluator, 'evaluate'>;
  readonly entities?: EntityService;
  readonly leaseMs?: number;
  readonly signal?: AbortSignal;
  readonly queue?: Queue;
  /** True when its time is over. */
  readonly deadline?: () => boolean;
  readonly onUnexpected?: (error: unknown) => void;
}

/** Takes the events that wait and processes them, as the worker does. */
async function processNext(
  github: LiveIntegration,
  { leaseMs = LEASE_MS, ...options }: ProcessOptions = {},
): Promise<void> {
  const batch = await take({ ...BATCH, leaseMs });
  expect(batch.integrationId).toBe(github.integrationId);
  await processEvents(batch, {
    queue: options.queue ?? queue,
    integration: await github.load(),
    adapter: source.adapter,
    evaluator: options.evaluator ?? world.evaluator,
    entities: options.entities ?? world.entities,
    pool: world.db.app,
    leaseMs,
    signal: options.signal ?? new AbortController().signal,
    deadline: options.deadline ?? (() => false),
    ...(options.onUnexpected && { onUnexpected: options.onUnexpected }),
  });
}

/** `done`, or how many times it was tried when it waits for another one. */
async function progressOf(ids: readonly string[]): Promise<(number | 'done')[]> {
  return Promise.all(
    ids.map(async (id) => {
      const row = await world.db.eventRow(id);
      if (row === undefined) throw new Error('the event does not exist');
      return row.processed_at === null ? row.attempts : 'done';
    }),
  );
}

async function connected(options?: ConnectOptions) {
  const tenant = await world.newTenant();
  return { tenant, github: await tenant.connect(options) };
}

describe('processing the events (task 8.2)', () => {
  it('A new pull request: its entity exists without a full sync', async () => {
    const { tenant, github } = await connected();
    const repository = world.stub.addRepository(github.account, { name: 'api' });
    const pull = world.stub.addPull(repository, { title: 'Add a cache' });
    const ids = await receive(
      world.stub.repositoryEvent('created', repository),
      world.stub.pullRequestEvent('opened', repository, pull),
    );

    await processNext(github);

    const name = `${github.account.login}:api`;
    expect(await tenant.find(REPOSITORY, name)).toMatchObject({ title: 'api' });
    expect(await tenant.find(PULL_REQUEST, `${name}:pull:1`)).toMatchObject({
      title: 'Add a cache',
      spec: { properties: { number: 1, state: 'open' }, relations: { repository: name } },
    });
    expect(await progressOf(ids)).toEqual(['done', 'done']);
    expect(await github.runs()).toEqual([]);
    expect(source.pages).toEqual([]);
    for (const event of await tenant.events()) {
      expect(event).toMatchObject({ actor_type: 'integration', actor_id: github.integrationId });
    }
  });

  it('Events out of order: the entity says closed', async () => {
    const { tenant, github } = await connected();
    const repository = world.stub.addRepository(github.account, { name: 'api' });
    const pull = world.stub.addPull(repository);
    const opened = world.stub.pullRequestEvent('opened', repository, pull);
    pull.state = 'closed';
    const closed = world.stub.pullRequestEvent('closed', repository, pull);
    const identifier = `${github.account.login}:api:pull:1`;
    await receive(world.stub.repositoryEvent('edited', repository), closed);
    await processNext(github);

    // It says that the pull request is open, and it comes later.
    clock.at = after(clock.at, minutes(1));
    const ids = await receive(opened);
    await processNext(github);

    expect(await progressOf(ids)).toEqual(['done']);
    expect(await tenant.find(PULL_REQUEST, identifier)).toMatchObject({
      spec: { properties: { state: 'closed' } },
    });
  });

  it('a team is updated with what the source says now, not with what the event said', async () => {
    const { tenant, github } = await connected();
    const team = world.stub.addTeam(github.account, { name: 'Harbor' });
    const event = world.stub.teamEvent('edited', team);
    team.name = 'Lighthouse';
    await receive(event);

    await processNext(github);

    expect(await tenant.find(TEAM, String(team.id))).toMatchObject({ title: 'Lighthouse' });
  });

  it('the same object many times in a batch is read once, and every event ends', async () => {
    const { github } = await connected();
    const repository = world.stub.addRepository(github.account);
    const pull = world.stub.addPull(repository);
    const other = world.stub.addPull(repository);
    const ids = await receive(
      world.stub.pullRequestEvent('opened', repository, pull),
      world.stub.pullRequestEvent('opened', repository, other),
      world.stub.pullRequestEvent('edited', repository, pull),
      world.stub.repositoryEvent('edited', repository),
      world.stub.pullRequestEvent('closed', repository, pull),
    );

    await processNext(github);

    expect(source.read).toHaveLength(3);
    expect(source.read).toEqual(
      expect.arrayContaining([
        { kind: 'pull-request', repository: repository.id, pullRequest: pull.number },
        { kind: 'pull-request', repository: repository.id, pullRequest: other.number },
        { kind: 'repository', repository: repository.id },
      ]),
    );
    expect(await progressOf(ids)).toEqual(ids.map(() => 'done'));
  });

  it('an object that no longer exists asks for a full sync, and that one deletes it', async () => {
    const { tenant, github } = await connected({
      mapping: mappingInput(REPOSITORY_BY_NAME, PULL_BY_NUMBER),
    });
    const repository = world.stub.addRepository(github.account, { name: 'api' });
    await receive(world.stub.repositoryEvent('created', repository));
    await processNext(github);
    expect(await tenant.identifiers(REPOSITORY)).toEqual(['api']);

    const event = world.stub.repositoryEvent('deleted', repository);
    world.stub.world.repositories = world.stub.world.repositories.filter(
      ({ id }) => id !== repository.id,
    );
    const ids = await receive(event);
    await processNext(github);

    // The event itself deletes nothing: only a full sync does all the checks.
    expect(await tenant.identifiers(REPOSITORY)).toEqual(['api']);
    expect(await progressOf(ids)).toEqual(['done']);
    const runs = await github.runs();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ type: 'full', state: 'queued', requested_by_type: 'system' });

    const report = await syncOf(github);
    expect(report).toMatchObject({ state: 'succeeded' });
    expect(await tenant.identifiers(REPOSITORY)).toEqual([]);
  });

  it('repositories that changed in the installation ask for one full sync', async () => {
    const { github } = await connected();
    const installation = JSON.parse(
      world.stub.installationEvent('added', github.installation).body,
    ) as Record<string, unknown>;
    const event = (action: string): Event => ({
      event: 'installation_repositories',
      body: JSON.stringify({ ...installation, action }),
    });
    const ids = await receive(event('added'), event('removed'));

    await processNext(github);

    expect(await progressOf(ids)).toEqual(['done', 'done']);
    expect(await github.runs()).toHaveLength(1);
    expect(source.read).toEqual([]);
  });

  it('writes with every resource of its kind, and with no other', async () => {
    const { tenant, github } = await connected({
      mapping: mappingInput(
        { ...REPOSITORY_BY_NAME, identifier: '"first-\\(.name)"' },
        PULL_BY_NUMBER,
        { ...REPOSITORY_BY_NAME, identifier: '"second-\\(.name)"', blueprint: `"${TEAM}"` },
      ),
    });
    await receive(
      world.stub.repositoryEvent(
        'edited',
        world.stub.addRepository(github.account, { name: 'api' }),
      ),
    );

    await processNext(github);

    expect(source.read).toHaveLength(1);
    expect(await tenant.identifiers(REPOSITORY)).toEqual(['first-api']);
    expect(await tenant.identifiers(TEAM)).toEqual(['second-api']);
    expect(await tenant.identifiers(PULL_REQUEST)).toEqual([]);
  });

  it('Objects that the selector leaves out: nothing is written, and the event ends', async () => {
    const { tenant, github } = await connected({
      mapping: mappingInput({ ...PULL_BY_NUMBER, query: '.state == "open"' }),
    });
    const repository = world.stub.addRepository(github.account, { name: 'api' });
    const pull = world.stub.addPull(repository, { state: 'closed' });
    const ids = await receive(world.stub.pullRequestEvent('closed', repository, pull));

    await processNext(github);

    expect(await tenant.events()).toEqual([]);
    expect(await progressOf(ids)).toEqual(['done']);
  });

  it.each([
    // Its repository is not in the catalog.
    ['a target that does not exist', undefined],
    ['an expression that fails', mappingInput({ ...PULL_BY_NUMBER, title: '.title | keys' })],
    ['a value that the catalog refuses', mappingInput({ ...PULL_BY_NUMBER, title: '""' })],
    ['a blueprint that does not exist', mappingInput({ ...PULL_BY_NUMBER, blueprint: '"none"' })],
  ])('%s is not a failure of the event, and the others go on', async (_name, mapping) => {
    const { tenant, github } = await connected({
      ...(mapping && {
        mapping: { resources: [...(mapping['resources'] as unknown[]), ...teamsOnly()] },
      }),
    });
    const repository = world.stub.addRepository(github.account);
    const team = world.stub.addTeam(github.account);
    const ids = await receive(
      world.stub.pullRequestEvent('opened', repository, world.stub.addPull(repository)),
      world.stub.teamEvent('created', team),
    );

    await processNext(github);

    expect(await tenant.identifiers(PULL_REQUEST)).toEqual([]);
    expect(await tenant.identifiers(TEAM)).toEqual([String(team.id)]);
    expect(await progressOf(ids)).toEqual(['done', 'done']);
  });

  it('an event that was stored wrong does not stop the others', async () => {
    const { tenant, github } = await connected({ mapping: mappingInput(REPOSITORY_BY_NAME) });
    await world.db.event(github.externalId, { receivedAt: before(clock.at, minutes(1)) });
    const repository = world.stub.addRepository(github.account, { name: 'api' });
    const ids = await receive(world.stub.repositoryEvent('created', repository));

    await processNext(github);

    expect(await tenant.identifiers(REPOSITORY)).toEqual(['api']);
    expect(await progressOf(ids)).toEqual(['done']);
  });

  it('Two organizations with the same names: each event writes only in its own', async () => {
    const mapping = mappingInput(REPOSITORY_BY_NAME);
    const one = await connected({ mapping });
    const two = await connected({ mapping });
    for (const [{ github }, description] of [
      [one, 'Of the first'],
      [two, 'Of the second'],
    ] as const) {
      const repository = world.stub.addRepository(github.account, { name: 'api', description });
      await receive(world.stub.repositoryEvent('created', repository));
      await processNext(github);
    }

    for (const [{ tenant, github }, description] of [
      [one, 'Of the first'],
      [two, 'Of the second'],
    ] as const) {
      expect(await tenant.find(REPOSITORY, 'api')).toMatchObject({
        spec: { properties: { description } },
      });
      expect(await tenant.events()).toEqual([
        {
          action: 'created',
          actor_type: 'integration',
          actor_id: github.integrationId,
          resource_identifier: 'api',
        },
      ]);
    }
  });

  it('An organization that is being deleted: nothing of a batch is read or written', async () => {
    const { tenant, github } = await connected();
    const repository = world.stub.addRepository(github.account);
    await receive(world.stub.repositoryEvent('created', repository));
    const batch = await take();
    await world.db.deletionMarker(tenant.tenantId, 'pending');

    await processEvents(batch, {
      queue,
      integration: await github.load(),
      adapter: source.adapter,
      evaluator: world.evaluator,
      entities: world.entities,
      pool: world.db.app,
      leaseMs: LEASE_MS,
      signal: new AbortController().signal,
      deadline: () => false,
    });

    expect(source.read).toEqual([]);
    expect(await tenant.events()).toEqual([]);
  });

  it('An organization whose deletion starts while an object is read: it is not written', async () => {
    const { tenant, github } = await connected();
    await receive(
      world.stub.repositoryEvent('created', world.stub.addRepository(github.account)),
      world.stub.teamEvent('created', world.stub.addTeam(github.account)),
    );
    source.onRead = async () => {
      if (source.read.length === 1) await world.db.deletionMarker(tenant.tenantId, 'pending');
    };

    await processNext(github);

    expect(source.read).toHaveLength(1);
    expect(await tenant.events()).toEqual([]);
  });

  it('keeps the batch while the source makes it wait', async () => {
    const { tenant, github } = await connected({ mapping: mappingInput(REPOSITORY_BY_NAME) });
    const repository = world.stub.addRepository(github.account, { name: 'api' });
    const ids = await receive(world.stub.repositoryEvent('created', repository));
    const realTime = createQueue({ pool: world.db.workers[0] });
    const renewals: boolean[] = [];
    const wait = gate();
    source.onRead = (_ref, signal) => wait.pass(signal);

    const processing = processNext(github, {
      leaseMs: 900,
      queue: {
        ...queue,
        renewEvents: async (...args) => {
          const renewed = await realTime.renewEvents(...args);
          renewals.push(renewed);
          return renewed;
        },
      },
    });
    await wait.reached;
    // The ones before the read do not count.
    const atFirst = renewals.length;
    await vi.waitFor(
      () => {
        expect(renewals.length).toBeGreaterThanOrEqual(atFirst + 2);
      },
      { timeout: 10_000, interval: 20 },
    );
    wait.open();
    await processing;

    expect(await tenant.identifiers(REPOSITORY)).toEqual(['api']);
    expect(await progressOf(ids)).toEqual(['done']);
    const atTheEnd = renewals.length;
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(renewals).toHaveLength(atTheEnd);
  });

  it('a batch that another worker took meanwhile is not written by the first one', async () => {
    const { tenant, github } = await connected();
    await receive(world.stub.repositoryEvent('created', world.stub.addRepository(github.account)));
    source.onRead = async () => {
      clock.at = after(clock.at, LEASE_MS + 1);
      await createQueue({ pool: world.db.workers[1], now: clock.now }).takeEvents(BATCH);
    };

    await processNext(github);

    expect(await tenant.events()).toEqual([]);
  });

  it('stops when its signal ends, and no event is lost', async () => {
    const { tenant, github } = await connected();
    const stop = new AbortController();
    const ids = await receive(
      world.stub.repositoryEvent('created', world.stub.addRepository(github.account)),
      world.stub.teamEvent('created', world.stub.addTeam(github.account)),
    );
    source.onRead = (_ref, signal) => {
      stop.abort();
      return gate().pass(signal);
    };

    await processNext(github, { signal: stop.signal });

    expect(source.read).toHaveLength(1);
    expect(await tenant.events()).toEqual([]);
    source.onRead = undefined;
    clock.at = after(clock.at, LONG_WAIT_MS);
    await processNext(github);
    expect(await progressOf(ids)).toEqual(['done', 'done']);
    expect(await tenant.events()).toHaveLength(2);
  });
});

/** The resource of the teams of the default mapping, which nothing here breaks. */
function teamsOnly(): unknown[] {
  return mappingInput({
    kind: 'team',
    identifier: '.id | tostring',
    title: '.name',
    blueprint: `"${TEAM}"`,
  })['resources'] as unknown[];
}

/** The full sync of an integration, with the source that the events read. */
async function syncOf(github: LiveIntegration, entities: EntityService = world.entities) {
  return runFullSync({
    integration: await github.load(),
    adapter: source.adapter,
    evaluator: world.evaluator,
    entities,
    pool: world.db.app,
    acceptDeletions: false,
    mayContinue: () => Promise.resolve(true),
    mayWait: false,
    deadline: () => false,
    signal: new AbortController().signal,
  });
}

describe('retries (task 8.3)', () => {
  /** A repository whose reads fail while `fails` says so, from the first one. */
  async function failing(fails: (attempt: number) => boolean) {
    const { tenant, github } = await connected({ mapping: mappingInput(REPOSITORY_BY_NAME) });
    const repository = world.stub.addRepository(github.account, { name: 'api' });
    const ids = await receive(world.stub.repositoryEvent('created', repository));
    source.onRead = () => {
      if (fails(source.read.length)) throw new SourceError('source_unavailable');
    };
    return { tenant, github, ids };
  }

  const waitForTheNextTry = (): void => {
    clock.at = after(clock.at, LONG_WAIT_MS);
  };

  it('an event that fails five times is given up, and waits for the next full sync', async () => {
    const { tenant, github, ids } = await failing(() => true);

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await processNext(github);
      expect(await progressOf(ids)).toEqual([attempt === 5 ? 'done' : attempt]);
      waitForTheNextTry();
    }

    expect(await queue.takeEvents(BATCH)).toBeNull();
    expect(source.read).toHaveLength(5);
    expect(await tenant.identifiers(REPOSITORY)).toEqual([]);
    expect(await github.runs()).toEqual([]);

    expect(await syncOf(github)).toMatchObject({ state: 'succeeded' });
    expect(await tenant.identifiers(REPOSITORY)).toEqual(['api']);
  });

  it('an event that works at the third try ends there', async () => {
    const { tenant, github, ids } = await failing((attempt) => attempt < 3);

    await processNext(github);
    waitForTheNextTry();
    await processNext(github);
    waitForTheNextTry();
    expect(await tenant.identifiers(REPOSITORY)).toEqual([]);
    await processNext(github);

    expect(await tenant.identifiers(REPOSITORY)).toEqual(['api']);
    expect(await progressOf(ids)).toEqual(['done']);
    waitForTheNextTry();
    expect(await queue.takeEvents(BATCH)).toBeNull();
  });

  it('one that fails does not stop the others, and all the events of its object wait', async () => {
    const { tenant, github } = await connected();
    const repository = world.stub.addRepository(github.account);
    const team = world.stub.addTeam(github.account);
    source.onRead = ({ kind }) => {
      if (kind === 'repository') throw new SourceError('source_unavailable');
    };
    const ids = await receive(
      world.stub.repositoryEvent('created', repository),
      world.stub.teamEvent('created', team),
      world.stub.repositoryEvent('edited', repository),
    );

    await processNext(github);

    expect(await progressOf(ids)).toEqual([1, 'done', 1]);
    expect(await tenant.identifiers(TEAM)).toEqual([String(team.id)]);
  });

  it('a failure of the infrastructure is tried again', async () => {
    const { tenant, github } = await connected({ mapping: mappingInput(REPOSITORY_BY_NAME) });
    const repository = world.stub.addRepository(github.account, { name: 'api' });
    const ids = await receive(world.stub.repositoryEvent('created', repository));

    await processNext(github, {
      entities: {
        ...world.entities,
        create: () => Promise.reject(new Error('The connection was lost')),
      },
    });
    expect(await progressOf(ids)).toEqual([1]);

    waitForTheNextTry();
    await processNext(github);
    expect(await progressOf(ids)).toEqual(['done']);
    expect(await tenant.identifiers(REPOSITORY)).toEqual(['api']);
  });

  it('a refused token is tried again, and the integration stays active', async () => {
    const { tenant, github } = await connected({ mapping: mappingInput(REPOSITORY_BY_NAME) });
    const repository = world.stub.addRepository(github.account, { name: 'api' });
    const ids = await receive(world.stub.repositoryEvent('created', repository));
    source.onRead = () => {
      throw new SourceError('source_unauthorized');
    };

    await processNext(github);
    expect(await progressOf(ids)).toEqual([1]);
    expect((await github.row()).state).toBe('active');

    source.onRead = undefined;
    waitForTheNextTry();
    await processNext(github);
    expect(await progressOf(ids)).toEqual(['done']);
    expect(await tenant.identifiers(REPOSITORY)).toEqual(['api']);
  });

  it.each([
    // It would take as long again.
    ['mapping_timeout', 'ends the event', 'done'],
    // Its turn did not come, which says nothing about the mapping.
    ['mapping_busy', 'is tried again', 1],
  ] as const)('a mapping that fails with %s %s', async (code, _what, progress) => {
    const { tenant, github } = await connected({ mapping: mappingInput(REPOSITORY_BY_NAME) });
    const repository = world.stub.addRepository(github.account, { name: 'api' });
    const ids = await receive(world.stub.repositoryEvent('created', repository));

    await processNext(github, {
      evaluator: { evaluate: () => Promise.reject(new MappingError(code)) },
    });

    expect(await progressOf(ids)).toEqual([progress]);
    expect(await tenant.identifiers(REPOSITORY)).toEqual([]);
  });

  it('a full sync that could not be asked for is tried again', async () => {
    const { github } = await connected();
    const repository = world.stub.addRepository(github.account);
    const event = world.stub.repositoryEvent('deleted', repository);
    world.stub.world.repositories.pop();
    const ids = await receive(event);

    await processNext(github, {
      queue: { ...queue, requestSync: () => Promise.reject(new Error('The connection was lost')) },
    });

    expect(await progressOf(ids)).toEqual([1]);
  });
});

describe('a batch that goes back (design D7, Q15)', () => {
  const notBefore = (ids: readonly string[]) =>
    Promise.all(ids.map(async (id) => (await world.db.eventRow(id))?.not_before));

  it('the limit of the source: every event that did not end waits until its time', async () => {
    const { tenant, github } = await connected();
    const team = world.stub.addTeam(github.account);
    const [one, other] = [
      world.stub.addRepository(github.account),
      world.stub.addRepository(github.account),
    ];
    const [done = '', ...left] = await receive(
      world.stub.teamEvent('created', team),
      world.stub.repositoryEvent('created', one),
      world.stub.repositoryEvent('created', other),
      world.stub.repositoryEvent('edited', one),
    );
    const until = after(clock.at, minutes(50));
    source.onRead = ({ kind }) => {
      if (kind === 'repository') throw new SourceError('source_rate_limited', until.getTime());
    };

    await processNext(github);

    expect(await progressOf([done, ...left])).toEqual(['done', 0, 0, 0]);
    expect(await notBefore(left)).toEqual([until, until, until]);
    expect(source.read).toHaveLength(2);

    source.onRead = undefined;
    clock.at = before(until, 1);
    expect(await queue.takeEvents(BATCH)).toBeNull();
    clock.at = until;
    await processNext(github);
    expect(await progressOf(left)).toEqual(['done', 'done', 'done']);
    expect(await tenant.identifiers(REPOSITORY)).toHaveLength(2);
  });

  it('its time is over: those that are left wait for a minute', async () => {
    const { github } = await connected();
    const [first = '', ...left] = await receive(
      ...[1, 2, 3].map(() =>
        world.stub.repositoryEvent('created', world.stub.addRepository(github.account)),
      ),
    );
    let isOver = false;
    const startedAt = Date.now();

    await processNext(github, {
      deadline: () => isOver,
      queue: {
        ...queue,
        finishEvent: async (event) => {
          isOver = true;
          return queue.finishEvent(event);
        },
      },
    });

    expect(await progressOf([first, ...left])).toEqual(['done', 0, 0]);
    // From the time that it stopped, which is of the process and not of the queue.
    const [one, other] = await notBefore(left);
    expect(one).toEqual(other);
    expect(one?.getTime()).toBeGreaterThanOrEqual(startedAt + minutes(1));
    expect(one?.getTime()).toBeLessThanOrEqual(Date.now() + minutes(1));
    expect(source.read).toHaveLength(1);
  });

  describe('its time is over during an event', () => {
    const SEVERAL = {
      ...REPOSITORY_BY_NAME,
      // More than the four that are written at once (056 design D2).
      itemsToParse: '[range(6)]',
      identifier: '"\\(.name)-\\(.item)"',
    };

    /** Three events, each of its own repository. The first one is of `api`. */
    async function threeEvents(...resources: readonly ResourceParts[]) {
      const { tenant, github } = await connected({ mapping: mappingInput(...resources) });
      const ids = await receive(
        ...['api', 'web', 'docs'].map((name) =>
          world.stub.repositoryEvent('created', world.stub.addRepository(github.account, { name })),
        ),
      );
      return { tenant, github, ids };
    }

    /** The first one failed once, and the others only wait for a minute. */
    async function expectToGoBack(ids: readonly string[], startedAt: number): Promise<void> {
      expect(await progressOf(ids)).toEqual([1, 0, 0]);
      const [underWay, one, other] = await notBefore(ids);
      expect(underWay).toEqual(after(clock.at, 30_000));
      expect(one).toEqual(other);
      expect(one?.getTime()).toBeGreaterThanOrEqual(startedAt + minutes(1));
      expect(one?.getTime()).toBeLessThanOrEqual(Date.now() + minutes(1));
      expect(source.read).toHaveLength(1);
    }

    it('stops between two writes of one object, and that event is tried again', async () => {
      const { tenant, github, ids } = await threeEvents(SEVERAL);
      let isOver = false;
      const onUnexpected = vi.fn();
      const startedAt = Date.now();

      await processNext(github, {
        deadline: () => isOver,
        onUnexpected,
        entities: {
          ...world.entities,
          create: async (...args) => {
            const created = await world.entities.create(...args);
            isOver = true;
            return created;
          },
        },
      });

      expect(await tenant.identifiers(REPOSITORY)).toEqual(['api-0', 'api-1', 'api-2', 'api-3']);
      await expectToGoBack(ids, startedAt);
      expect(onUnexpected).not.toHaveBeenCalled();

      clock.at = after(clock.at, LONG_WAIT_MS);
      await processNext(github);
      expect(await progressOf(ids)).toEqual(['done', 'done', 'done']);
      expect(await tenant.identifiers(REPOSITORY)).toHaveLength(18);
    });

    it('stops before the next resource, also after one that failed', async () => {
      const { tenant, github, ids } = await threeEvents(REPOSITORY_BY_NAME, SEVERAL);
      let isOver = false;
      const onUnexpected = vi.fn();
      const evaluate = vi.fn<Evaluator['evaluate']>(() => {
        isOver = true;
        return Promise.reject(new MappingError('mapping_timeout'));
      });
      const startedAt = Date.now();

      await processNext(github, { deadline: () => isOver, onUnexpected, evaluator: { evaluate } });

      expect(evaluate).toHaveBeenCalledTimes(1);
      expect(await tenant.events()).toEqual([]);
      await expectToGoBack(ids, startedAt);
      expect(onUnexpected).not.toHaveBeenCalled();
    });
  });
});

describe('the state of the installation (task 8.4)', () => {
  const installationEvent = (github: LiveIntegration, action: string): Event =>
    world.stub.installationEvent(action, github.installation);

  /** An integration with a repository in the catalog. */
  async function withEntities() {
    const { tenant, github } = await connected({ mapping: mappingInput(REPOSITORY_BY_NAME) });
    const repository = world.stub.addRepository(github.account, { name: 'api' });
    await receive(world.stub.repositoryEvent('created', repository));
    await processNext(github);
    source.read.length = 0;
    return { tenant, github, repository };
  }

  it('The App is removed in GitHub: it needs attention, its syncs stop and its entities stay', async () => {
    const { tenant, github, repository } = await withEntities();
    const waitingRun = await github.queueRun();
    const events = [
      installationEvent(github, 'deleted'),
      world.stub.repositoryEvent('edited', repository),
    ];
    world.stub.removeInstallation(github.installation.id);
    const ids = await receive(...events);

    await processNext(github);

    expect((await github.row()).state).toBe('needs_attention');
    expect(await progressOf(ids)).toEqual(['done', 'done']);
    // There is nobody to ask, and an event after the removal is no reason to do it.
    expect(source.read).toEqual([]);

    clock.at = after(clock.at, minutes(120));
    await queue.requestHourly();
    expect(await queue.takeRun(LEASE)).toBeNull();
    expect((await github.runs()).map(({ id }) => id)).toEqual([waitingRun]);
    expect(await tenant.identifiers(REPOSITORY)).toEqual(['api']);
  });

  it.each(['suspended', 'needs_attention'] as const)(
    'an event of an object reads nothing while the integration is %s',
    async (state) => {
      const { tenant, github, repository } = await withEntities();
      await world.db.setIntegrationState(github, state);
      repository.description = 'Not to be read';
      const history = await tenant.events();
      const ids = await receive(world.stub.repositoryEvent('edited', repository));

      await processNext(github);

      expect(source.read).toEqual([]);
      expect(await tenant.events()).toEqual(history);
      expect(await progressOf(ids)).toEqual(['done']);
      expect((await github.row()).state).toBe(state);
    },
  );

  it('suspended and active again: a full sync brings what changed meanwhile', async () => {
    const { tenant, github } = await withEntities();

    await receive(installationEvent(github, 'suspend'));
    await processNext(github);
    expect((await github.row()).state).toBe('suspended');
    expect(await github.runs()).toEqual([]);
    expect(await tenant.identifiers(REPOSITORY)).toEqual(['api']);

    await receive(installationEvent(github, 'unsuspend'));
    await processNext(github);
    expect((await github.row()).state).toBe('active');
    const runs = await github.runs();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ state: 'queued', requested_by_type: 'system' });
    expect(await queue.takeRun(LEASE)).toMatchObject({ id: runs[0]?.id });
  });

  it('suspended and active again in one batch: the last one stays', async () => {
    const { github } = await withEntities();
    const ids = await receive(
      installationEvent(github, 'suspend'),
      installationEvent(github, 'unsuspend'),
    );

    await processNext(github);

    expect((await github.row()).state).toBe('active');
    expect(await github.runs()).toHaveLength(1);
    expect(await progressOf(ids)).toEqual(['done', 'done']);
  });

  it('changes only the integration of that installation', async () => {
    const { github } = await withEntities();
    const { github: other } = await connected();
    await receive(installationEvent(github, 'deleted'));

    await processNext(github);

    expect((await other.row()).state).toBe('active');
  });
});

describe('an event during a full sync (task 8.5)', () => {
  it('the entity that it wrote is not deleted by that sync, which never saw it', async () => {
    const { tenant, github } = await connected({ mapping: mappingInput(REPOSITORY_BY_NAME) });
    const moved = world.stub.addRepository(github.account, { name: 'moved' });
    const gone = world.stub.addRepository(github.account, { name: 'gone' });
    await syncOf(github);
    expect(await tenant.identifiers(REPOSITORY)).toEqual(['gone', 'moved']);
    world.stub.world.repositories = world.stub.world.repositories.filter(
      ({ id }) => id !== gone.id,
    );

    // The pages move in both reads, and the event is processed between them and the deletions.
    let processed = false;
    source.onPage = async ({ objects }) => {
      if (!processed) {
        processed = true;
        await receive(world.stub.repositoryEvent('edited', moved));
        await processNext(github);
      }
      return objects.filter((object) => (object as { id: number }).id !== moved.id);
    };
    const report = await syncOf(github);

    expect(source.read).toHaveLength(1);
    expect(report.counts['repository']).toMatchObject({ deleted: 1 });
    expect(await tenant.identifiers(REPOSITORY)).toEqual(['moved']);
  });

  it.each(['created', 'updated'] as const)(
    'both write the same entity at the same time: it is %s once, and nothing fails',
    async (outcome) => {
      const { tenant, github } = await connected({ mapping: mappingInput(REPOSITORY_BY_NAME) });
      const repository = world.stub.addRepository(github.account, { name: 'api' });
      if (outcome === 'updated') await syncOf(github);
      const history = await tenant.events();
      repository.description = 'What GitHub says now';
      const ids = await receive(world.stub.repositoryEvent('edited', repository));

      // Each one read the entity as it was, and then both write.
      const { entities } = world;
      const both = gate();
      let writers = 0;
      const together = async (): Promise<void> => {
        writers += 1;
        if (writers === 2) both.open();
        await both.pass();
      };
      const meeting: EntityService = {
        ...entities,
        create: async (...args) => {
          await together();
          return entities.create(...args);
        },
        upsert: async (...args) => {
          await together();
          return entities.upsert(...args);
        },
      };
      const [report] = await Promise.all([
        syncOf(github, meeting),
        processNext(github, { entities: meeting }),
      ]);

      expect(writers).toBeGreaterThanOrEqual(2);
      expect(report).toMatchObject({ state: 'succeeded', problems: [] });
      expect(await progressOf(ids)).toEqual(['done']);
      expect(await tenant.find(REPOSITORY, 'api')).toMatchObject({
        spec: { properties: { description: 'What GitHub says now' } },
      });
      expect((await tenant.events()).slice(history.length)).toEqual([
        {
          action: outcome,
          actor_type: 'integration',
          actor_id: github.integrationId,
          resource_identifier: 'api',
        },
      ]);
    },
  );
});
