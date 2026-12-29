/**
 * Integration tests for tasks 5.2, 5.4, 5.5, 10.1 and 10.2 of 006-workflow-engine-core (design D4): the
 * worker, from the queue to the end of a run, and its other loops. The nodes, the triggers and the
 * cleaning of the versions are fakes. The scenarios are of `specs/workflows/spec.md`. The loop of the
 * results of the rules is of task 5.4 of 013-scorecards-integrations-and-groups (design D2).
 *
 * It runs on the real time of the database, with short intervals. A wait is for something to happen;
 * what must not happen is checked after something later happened.
 */
import { listen } from '@tayzu/db/worker';
import { createJqRunner } from '@tayzu/expressions';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { webhook } from '../definition/__fixtures__/definition.js';
import {
  before,
  type Call,
  chain,
  type EngineDatabase,
  entity,
  type FakeExecutors,
  fakeExecutors,
  type Gate,
  gate,
  minutes,
  openEngineDatabase,
  outputOf,
} from '../engine/__fixtures__/engine-world.js';
import { createConclusions } from '../engine/conclusions.js';
import type { NodeResult } from '../engine/node-executor.js';
import { createRunStore } from '../engine/run-store.js';
import { WAKE_CHANNEL } from '../queue/channel.js';
import { createRunQueue } from '../queue/run-queue.js';
import { createWorkflowWorker } from './worker.js';

type WorkerOptions = Parameters<typeof createWorkflowWorker>[0];

const NEVER_MS = 3_600_000;
const INTERVALS = {
  lookMs: 40,
  leaseMs: 120_000,
  stalledMs: 180_000,
  diedMs: NEVER_MS,
  eventsMs: NEVER_MS,
  schedulesMs: NEVER_MS,
  resultsMs: NEVER_MS,
  calculationsMs: NEVER_MS,
  timersMs: NEVER_MS,
  deadlinesMs: NEVER_MS,
  noticesMs: NEVER_MS,
  conclusionsMs: NEVER_MS,
  logsMs: NEVER_MS,
  cleanMs: NEVER_MS,
};
/** Nothing starts a run, and nothing is old. */
const NO_TRIGGERS: WorkerOptions['triggers'] = {
  readEvents: () => Promise.resolve(false),
  fireSchedules: () => Promise.resolve(),
  refreshResults: () => Promise.resolve(false),
  refreshCalculations: () => Promise.resolve(false),
  endTimers: () => Promise.resolve(false),
  refreshDeadlines: () => Promise.resolve(false),
  tellDeadlines: () => Promise.resolve(false),
};
/** Nothing follows the end of a run. */
const NO_CONCLUSIONS: WorkerOptions['conclusions'] = {
  conclude: () => Promise.resolve('idle'),
  round: () => Promise.resolve(),
};
const WAIT = { timeout: 15_000, interval: 20 };

let db: EngineDatabase;
const stops: (() => Promise<void>)[] = [];

beforeAll(async () => {
  db = await openEngineDatabase();
}, 120_000);

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.empty();
});

afterEach(async () => {
  await Promise.all(stops.splice(0).map((stop) => stop()));
});

const eventually = (check: () => unknown): Promise<unknown> => vi.waitFor(check, WAIT);

/** A worker that is started now, and stopped at the end of the test. */
async function startWorker(
  { executors }: FakeExecutors,
  { intervals, ...options }: Partial<WorkerOptions> = {},
) {
  const [pool] = db.workers;
  const worker = createWorkflowWorker({
    queue: createRunQueue({ pool }),
    store: createRunStore({ pool: db.app }),
    executors,
    jqFactory: createJqRunner,
    listen: (onWake) => listen({ pool, channel: WAKE_CHANNEL, onWake }),
    triggers: NO_TRIGGERS,
    conclusions: NO_CONCLUSIONS,
    showLogs: () => Promise.resolve(false),
    cleanVersions: () => Promise.resolve(),
    readAges: () => Promise.resolve({ runs: 0, events: 0, schedules: 0 }),
    intervals: { ...INTERVALS, ...intervals },
    ...options,
  });
  let stopped: Promise<void> | undefined;
  const stop = () => (stopped ??= worker.stop());
  stops.push(stop);
  await worker.start();
  return { stop, health: () => worker.health() };
}

interface Held {
  readonly tenantId: string;
  readonly runId: string;
  readonly open: () => void;
}

/** A node that waits for the test, and counts how many are under way. */
function holding() {
  const held: Held[] = [];
  const active: string[] = [];
  const peak = { total: 0, ofTenant: 0 };
  const state = { free: false };
  const answer = async ({ context: { run } }: Call): Promise<NodeResult> => {
    const { tenantId, id: runId } = run;
    active.push(tenantId);
    peak.total = Math.max(peak.total, active.length);
    peak.ofTenant = Math.max(peak.ofTenant, active.filter((other) => other === tenantId).length);
    const one: Gate = gate();
    held.push({ tenantId, runId, open: one.open });
    if (!state.free) await one.pass();
    active.splice(active.indexOf(tenantId), 1);
    return { state: 'succeeded', output: outputOf('a') };
  };
  const openAll = (): void => {
    state.free = true;
    for (const { open } of held) open();
  };
  // A test that fails before it opens them could not stop its worker.
  stops.push(() => {
    openAll();
    return Promise.resolve();
  });
  return { answer, held, peak, openAll };
}

const aMinuteAgo = (): Date => before(new Date(), minutes(1));

async function statesOf(ids: readonly string[]): Promise<readonly string[]> {
  const rows = await Promise.all(ids.map((id) => db.runRow(id)));
  return rows.map(({ state }) => state);
}

async function succeeded(ids: readonly string[]): Promise<void> {
  await eventually(async () => {
    expect(new Set(await statesOf(ids))).toEqual(new Set(['succeeded']));
  });
}

describe('5.4 the places of the worker', () => {
  it('executes 8 runs at once, and at most 2 of the same tenant', async () => {
    const ids: string[] = [];
    for (let count = 0; count < 5; count += 1) {
      ids.push(...(await db.runs(await db.workflow(), 3, { createdAt: aMinuteAgo() })));
    }
    const { answer, held, peak, openAll } = holding();

    await startWorker(fakeExecutors({ a: answer }));
    await eventually(() => {
      expect(held).toHaveLength(8);
    });
    openAll();
    await succeeded(ids);

    expect(held.map(({ runId }) => runId).sort()).toEqual([...ids].sort());
    expect(peak).toEqual({ total: 8, ofTenant: 2 });
  });

  it('One organization with many runs: the run of another one starts at the next free place', async () => {
    const many = await db.workflow();
    await db.runs(many, 10, { createdAt: aMinuteAgo() });
    const { answer, held } = holding();
    await startWorker(fakeExecutors({ a: answer }), { places: 2, perTenant: 2 });
    await eventually(() => {
      expect(held).toHaveLength(2);
    });

    const other = await db.workflow();
    const runId = await db.run(other, { createdAt: new Date() });
    held[0]?.open();

    await eventually(() => {
      expect(held).toHaveLength(3);
    });
    expect(held[2]).toMatchObject({ tenantId: other.tenantId, runId });
  });
});

describe('5.2 waking the worker', () => {
  it('a notification starts a run without waiting for the next look', async () => {
    await startWorker(fakeExecutors(), { intervals: { lookMs: NEVER_MS } });

    // The worker looks once when it starts. The second run can only come from a notification.
    for (let round = 0; round < 2; round += 1) {
      const id = await db.run(await db.workflow(), { createdAt: aMinuteAgo() });
      await db.app.query(`select pg_notify($1, '')`, [WAKE_CHANNEL]);
      await succeeded([id]);
    }
  });

  it('finds a run that no notification told about', async () => {
    await startWorker(fakeExecutors());

    await succeeded([await db.run(await db.workflow(), { createdAt: aMinuteAgo() })]);
  });
});

describe('5.5 a run that ends the worker', () => {
  it('A run that ends the worker: it is failed with worker_died, its nodes are closed, and the others continue', async () => {
    const target = await db.workflow({ definition: chain(webhook('a'), webhook('b')) });
    const died = await db.run(target, {
      state: 'running',
      createdAt: aMinuteAgo(),
      attempts: 2,
      leaseUntil: before(new Date(), 1_000),
    });
    await db.node(target, died, 'a', { state: 'started' });
    const other = await db.run(await db.workflow(), { createdAt: aMinuteAgo() });
    const fakes = fakeExecutors();

    const conclusions = createConclusions({ pool: db.app, workerPool: db.workers[0] });
    await startWorker(fakes, { conclusions, intervals: { diedMs: 40 } });

    await succeeded([other]);
    await eventually(async () => {
      expect(await db.nodesOf(died)).toMatchObject({ a: { state: 'failed' } });
    });
    expect((await db.nodesOf(died))['a']?.finished_at).toBeInstanceOf(Date);
    expect(await db.runRow(died)).toMatchObject({ state: 'failed', reason: 'worker_died' });
    expect(fakes.calls.map(({ context }) => context.run.id)).toEqual([other]);
  });
});

describe('5.2 stopping the worker', () => {
  it('ends the node under way, gives the run back, and takes nothing more', async () => {
    const target = await db.workflow({ definition: chain(entity('a'), entity('b')) });
    const [first = '', second = ''] = await db.runs(target, 2, { createdAt: aMinuteAgo() });
    const { answer, held } = holding();
    const order: string[] = [];
    const fakes = fakeExecutors({
      a: async (call) => {
        const result = await answer(call);
        order.push('node');
        return result;
      },
    });
    const { stop } = await startWorker(fakes, { places: 1 });
    await eventually(() => {
      expect(held).toHaveLength(1);
    });

    const stopped = stop().then(() => order.push('stopped'));
    held[0]?.open();
    await stopped;

    expect(order).toEqual(['node', 'stopped']);
    expect(fakes.names()).toEqual(['a']);
    expect(await db.nodesOf(first)).toMatchObject({ a: { state: 'succeeded' } });
    expect(await db.runRow(first)).toMatchObject({ state: 'queued', attempts: 0, lease_id: null });
    expect(await db.runRow(second)).toMatchObject({ state: 'queued', attempts: 0 });
  });

  it('gives back a run that it was taking, without a turn of it', async () => {
    const runId = await db.run(await db.workflow(), { createdAt: aMinuteAgo() });
    const [pool] = db.workers;
    const queue = createRunQueue({ pool });
    const store = createRunStore({ pool: db.app });
    const load = vi.fn<typeof store.load>((run) => store.load(run));
    const taken = gate();
    const { stop } = await startWorker(fakeExecutors(), {
      places: 1,
      store: { ...store, load },
      queue: {
        ...queue,
        take: async (options) => {
          const run = await queue.take(options);
          await taken.pass();
          return run;
        },
      },
    });
    await taken.reached;

    const stopped = stop();
    taken.open();
    await stopped;

    expect(load).not.toHaveBeenCalled();
    expect(await db.runRow(runId)).toMatchObject({ state: 'queued', attempts: 0, lease_id: null });
  });
});

describe('10.1, 10.2 the triggers and the cleaning', () => {
  type Loops =
    | 'events'
    | 'schedules'
    | 'results'
    | 'calculations'
    | 'timers'
    | 'deadlines'
    | 'notices'
    | 'conclusions'
    | 'clean';
  const LOOPS: readonly Loops[] = [
    'events',
    'schedules',
    'results',
    'calculations',
    'timers',
    'deadlines',
    'notices',
    'conclusions',
    'clean',
  ];
  const INTERVAL_OF = {
    events: 'eventsMs',
    schedules: 'schedulesMs',
    results: 'resultsMs',
    calculations: 'calculationsMs',
    timers: 'timersMs',
    deadlines: 'deadlinesMs',
    notices: 'noticesMs',
    conclusions: 'conclusionsMs',
    clean: 'cleanMs',
  } as const;

  /** What each loop does in its turn. The runs are those of the real queue. */
  function doing(turns: Partial<Record<Loops, () => Promise<void>>>): Partial<WorkerOptions> {
    const [pool] = db.workers;
    return {
      triggers: {
        readEvents: async () => {
          await turns.events?.();
          return false;
        },
        fireSchedules: async () => turns.schedules?.(),
        refreshResults: async () => {
          await turns.results?.();
          return false;
        },
        refreshCalculations: async () => {
          await turns.calculations?.();
          return false;
        },
        endTimers: async () => {
          await turns.timers?.();
          return false;
        },
        refreshDeadlines: async () => {
          await turns.deadlines?.();
          return false;
        },
        tellDeadlines: async () => {
          await turns.notices?.();
          return false;
        },
      },
      conclusions: { ...NO_CONCLUSIONS, round: async () => turns.conclusions?.() },
      queue: {
        ...createRunQueue({ pool }),
        clean: async () => {
          await turns.clean?.();
          return [];
        },
      },
    };
  }

  const oneRun = async (): Promise<string> =>
    db.run(await db.workflow(), { createdAt: aMinuteAgo() });

  it('each one has a turn when the worker starts', async () => {
    const turns: Loops[] = [];
    const turnOf = (loop: Loops) => () => {
      turns.push(loop);
      return Promise.resolve();
    };
    await startWorker(
      fakeExecutors(),
      doing({
        events: turnOf('events'),
        schedules: turnOf('schedules'),
        results: turnOf('results'),
        calculations: turnOf('calculations'),
        timers: turnOf('timers'),
        deadlines: turnOf('deadlines'),
        notices: turnOf('notices'),
        conclusions: turnOf('conclusions'),
        clean: turnOf('clean'),
      }),
    );

    await eventually(() => {
      expect([...turns].sort()).toEqual([...LOOPS].sort());
    });
  });

  it.each(LOOPS)(
    '%s has its own interval, and an error does not end it or the runs',
    async (loop) => {
      const error = new Error('the database is down');
      const onError = vi.fn();
      let turns = 0;
      const id = await oneRun();
      await startWorker(fakeExecutors(), {
        ...doing({
          [loop]: () => {
            turns += 1;
            return turns === 1 ? Promise.reject(error) : Promise.resolve();
          },
        }),
        onError,
        intervals: { [INTERVAL_OF[loop]]: 20 },
      });

      await succeeded([id]);
      await eventually(() => {
        expect(turns).toBeGreaterThanOrEqual(3);
      });
      expect(onError.mock.calls).toEqual([[error]]);
    },
  );

  it('reads again at once while there can be more events', async () => {
    const answers = [true, true, false];
    const readEvents = vi.fn(() => Promise.resolve(answers.shift() ?? false));
    await startWorker(fakeExecutors(), { triggers: { ...NO_TRIGGERS, readEvents } });

    await eventually(() => {
      expect(readEvents).toHaveBeenCalledTimes(3);
    });
  });

  it.each([
    'refreshResults',
    'refreshCalculations',
    'endTimers',
    'refreshDeadlines',
    'tellDeadlines',
  ] as const)('looks again at once while there can be more of %s', async (turn) => {
    const answers = [true, true, false];
    const refresh = vi.fn(() => Promise.resolve(answers.shift() ?? false));
    await startWorker(fakeExecutors(), { triggers: { ...NO_TRIGGERS, [turn]: refresh } });

    await eventually(() => {
      expect(refresh).toHaveBeenCalledTimes(3);
    });
  });

  it('results of rules that take long do not hold back the changes of the catalog', async () => {
    const slow = gate();
    stops.push(() => {
      slow.open();
      return Promise.resolve();
    });
    const readEvents = vi.fn(() => Promise.resolve(false));
    const refreshResults = async (): Promise<boolean> => {
      await slow.pass();
      return false;
    };
    await startWorker(fakeExecutors(), {
      triggers: { ...NO_TRIGGERS, readEvents, refreshResults },
      intervals: { eventsMs: 20 },
    });
    await slow.reached;
    const earlier = readEvents.mock.calls.length;

    await eventually(() => {
      expect(readEvents.mock.calls.length).toBeGreaterThan(earlier + 2);
    });
  });

  it('an error of one organization is reported', async () => {
    const error = new Error('of one organization');
    const onError = vi.fn();
    const triggers: WorkerOptions['triggers'] = {
      readEvents: ({ onError: report }) => {
        report(error);
        return Promise.resolve(false);
      },
      fireSchedules: ({ onError: report }) => {
        report(error);
        return Promise.resolve();
      },
      refreshResults: ({ onError: report }) => {
        report(error);
        return Promise.resolve(false);
      },
      refreshCalculations: ({ onError: report }) => {
        report(error);
        return Promise.resolve(false);
      },
      endTimers: ({ onError: report }) => {
        report(error);
        return Promise.resolve(false);
      },
      refreshDeadlines: ({ onError: report }) => {
        report(error);
        return Promise.resolve(false);
      },
      tellDeadlines: ({ onError: report }) => {
        report(error);
        return Promise.resolve(false);
      },
    };
    const conclusions: WorkerOptions['conclusions'] = {
      ...NO_CONCLUSIONS,
      round: ({ onError: report }) => {
        report(error);
        return Promise.resolve();
      },
    };
    await startWorker(fakeExecutors(), { triggers, conclusions, onError });

    await eventually(() => {
      expect(onError.mock.calls).toEqual(Array(8).fill([error]));
    });
  });

  it('an unexpected error of a node is reported', async () => {
    const error = new RangeError('unexpected');
    const onError = vi.fn();
    const id = await oneRun();
    await startWorker(fakeExecutors({ a: () => Promise.reject(error) }), { onError });

    await eventually(async () => {
      expect(await db.runRow(id)).toMatchObject({ state: 'failed', reason: 'internal_error' });
    });
    expect(onError.mock.calls).toEqual([[error]]);
  });

  it('after the runs, it cleans the versions that they had', async () => {
    const target = await db.workflow();
    await db.run(target, { state: 'succeeded', createdAt: before(new Date(), minutes(91 * 1440)) });
    const cleanVersions = vi.fn<WorkerOptions['cleanVersions']>(() => Promise.resolve());

    await startWorker(fakeExecutors(), { cleanVersions });

    await eventually(() => {
      expect(cleanVersions).toHaveBeenCalledWith([target]);
    });
    const { rows } = await db.owner.query('select id from workflow_run');
    expect(rows).toEqual([]);
  });

  it.each(LOOPS)('is not healthy while the turn of %s is stuck', async (loop) => {
    const { reached, pass, open } = gate();
    stops.push(() => {
      open();
      return Promise.resolve();
    });
    const { health } = await startWorker(fakeExecutors(), {
      ...doing({ [loop]: pass }),
      intervals: { stalledMs: 200 },
    });
    await reached;

    await eventually(() => {
      expect(health()).toBe(false);
    });
    open();
    await eventually(() => {
      expect(health()).toBe(true);
    });
  });

  it.each(LOOPS)('stopping waits for the turn of %s', async (loop) => {
    const { reached, pass, open } = gate();
    const order: string[] = [];
    const { stop } = await startWorker(
      fakeExecutors(),
      doing({
        [loop]: async () => {
          await pass();
          order.push('turn');
        },
      }),
    );
    await reached;

    const stopped = stop().then(() => order.push('stopped'));
    open();
    await stopped;

    expect(order).toEqual(['turn', 'stopped']);
  });

  it('tells the triggers and the conclusions that it stops', async () => {
    const signals: AbortSignal[] = [];
    const untilStopped = ({ signal }: { readonly signal: AbortSignal }): Promise<void> => {
      signals.push(signal);
      return new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          resolve();
        });
      });
    };
    const { stop } = await startWorker(fakeExecutors(), {
      triggers: {
        readEvents: async (round) => {
          await untilStopped(round);
          return false;
        },
        fireSchedules: untilStopped,
        refreshResults: async (round) => {
          await untilStopped(round);
          return false;
        },
        refreshCalculations: async (round) => {
          await untilStopped(round);
          return false;
        },
        endTimers: async (round) => {
          await untilStopped(round);
          return false;
        },
        refreshDeadlines: async (round) => {
          await untilStopped(round);
          return false;
        },
        tellDeadlines: async (round) => {
          await untilStopped(round);
          return false;
        },
      },
      conclusions: { ...NO_CONCLUSIONS, round: untilStopped },
    });
    await eventually(() => {
      expect(signals).toHaveLength(8);
    });

    // It would never end without them.
    await stop();

    expect(signals.map(({ aborted }) => aborted)).toEqual(Array(8).fill(true));
  });
});
