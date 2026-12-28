/**
 * Integration tests for tasks 5.3, 5.5 and 5.6 of 006-workflow-engine-core (design D3, D4, D8):
 * executing a run, node by node, with the real PostgreSQL, the real queue and the real jq. The nodes
 * are fakes that record what they receive. The scenarios are of `specs/workflows/spec.md`.
 *
 * The clock starts now, so that a lease is good for the database too, and only the test moves it.
 */
import { createJqRunner, type JqRunner } from '@tayzu/expressions';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  condition,
  graph,
  link,
  MARKER,
  trigger,
  webhook,
  type Json,
} from '../definition/__fixtures__/definition.js';
import { createRunQueue, type TakenRun } from '../queue/run-queue.js';
import {
  after,
  chain,
  type Clock,
  clockAt,
  type EngineDatabase,
  entity,
  type FakeExecutors,
  fakeExecutors,
  gate,
  minutes,
  openEngineDatabase,
  outputOf,
  type Pool,
  type RunSeed,
  type SeededWorkflow,
  waitsUntil,
} from './__fixtures__/engine-world.js';
import { createConclusions } from './conclusions.js';
import { executeRun } from './execute-run.js';
import { type NodeContext, NodeFailure } from './node-executor.js';
import { createRunStore } from './run-store.js';

type ExecuteOptions = Parameters<typeof executeRun>[1];
type RunQueue = ReturnType<typeof createRunQueue>;

const LEASE_MS = minutes(2);
const KIB = 1024;
const ENDLESS = 'last(repeat(1))';
const ALL_THE_MEMORY = '[range(1e9)]';
const ASYNC = { synchronized: false };
const REPORT = { status: 'SUCCESS', output: { link: 'https://ci.example.com/7' } };

let db: EngineDatabase;
let clock: Clock;

beforeAll(async () => {
  db = await openEngineDatabase();
}, 120_000);

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.empty();
  clock = clockAt(new Date());
});

interface ProcessOptions extends Partial<Omit<ExecuteOptions, 'queue' | 'executors'>> {
  readonly queue?: Partial<RunQueue>;
}

/** A worker process with its own queue. `index` is its connection to the database. */
function workerProcess(index: 0 | 1, { executors }: FakeExecutors, options: ProcessOptions = {}) {
  const queue = createRunQueue({ pool: db.workers[index], now: clock.now });
  const stopping = new AbortController();
  const unexpected: unknown[] = [];

  async function take(): Promise<TakenRun> {
    const run = await queue.take({ leaseMs: options.leaseMs ?? LEASE_MS, perTenant: 100 });
    if (run === null) throw new Error('no run was taken');
    return run;
  }

  async function execute(run: TakenRun): Promise<void> {
    try {
      await executeRun(run, {
        store: createRunStore({ pool: db.app, now: clock.now }),
        executors,
        jqFactory: createJqRunner,
        leaseMs: LEASE_MS,
        signal: stopping.signal,
        onUnexpected: (error: unknown) => {
          unexpected.push(error);
        },
        ...options,
        queue: { ...queue, ...options.queue },
      });
    } finally {
      queue.leave(run);
    }
  }

  return {
    unexpected,
    take,
    execute,
    /** Takes a run and executes what it can. */
    next: async () => {
      await execute(await take());
    },
    stop: () => {
      stopping.abort();
    },
  };
}

interface Started extends SeededWorkflow {
  readonly runId: string;
}

/** A queued run of a new tenant. */
async function queued(definition: Json, seed: Partial<RunSeed> = {}): Promise<Started> {
  const target = await db.workflow({ definition });
  return { ...target, runId: await db.run(target, { createdAt: clock.at, ...seed }) };
}

/** Executes a new run once, with these nodes. */
async function executed(definition: Json, fakes: FakeExecutors, options?: ProcessOptions) {
  const started = await queued(definition);
  const { next, unexpected } = workerProcess(0, fakes, options);
  await next();
  return { ...started, ...(await stored(started.runId)), unexpected };
}

async function stored(runId: string) {
  return { run: await db.runRow(runId), nodes: await db.nodesOf(runId) };
}

const loseTheLease = (): void => {
  clock.at = after(clock.at, LEASE_MS + 1);
};

/** What one expression gives inside a node. */
async function read(
  context: NodeContext,
  code: string,
  more?: { readonly own?: object; readonly result?: unknown },
): Promise<unknown> {
  const found = (await context.evaluate([code], more)).get(code);
  if (found?.ok !== true) throw new Error('the expression failed');
  return found.value;
}

/** Answers with what an expression gives, as its output. */
const reads =
  (code: string) =>
  async ({ context }: { readonly context: NodeContext }) => ({
    state: 'succeeded' as const,
    output: { read: await read(context, code) },
  });

const failure = (reason: string) => ({ state: 'failed' as const, reason });

/** `form` leads to `a` and `b`, and both to `join`. */
const TWO_BRANCHES = graph(
  [trigger('form'), webhook('a'), webhook('b'), webhook('join')],
  [link('form', 'a'), link('form', 'b'), link('a', 'join'), link('b', 'join')],
);

describe('5.3 executing a run', () => {
  it('executes each node in order, and stores what it gave', async () => {
    const request = { method: 'POST', host: 'hooks.example.com', status: 200 };
    const fakes = fakeExecutors({ a: { state: 'succeeded', output: { id: 7 }, request } });

    const { run, nodes, unexpected } = await executed(chain(webhook('a'), entity('b')), fakes);

    expect(fakes.names()).toEqual(['a', 'b']);
    expect(run).toMatchObject({ state: 'succeeded', reason: null, failed_node: null });
    expect(run.finished_at).toBeInstanceOf(Date);
    expect(Object.keys(nodes).sort()).toEqual(['a', 'b']);
    expect(nodes).toMatchObject({
      a: { state: 'succeeded', attempt: 1, output: { id: 7 }, request, reason: null },
      b: { state: 'succeeded', attempt: 1, output: outputOf('b'), reason: null },
    });
    expect(nodes['a']?.finished_at).toBeInstanceOf(Date);
    expect(unexpected).toEqual([]);
  });

  it('saves each node before the next one starts, and asks for its lease before each', async () => {
    const steps: unknown[] = [];
    const { runId } = await queued(chain(entity('a'), entity('b')));
    const answer = async ({ node }: { readonly node: string }) => {
      const nodes = await db.nodesOf(runId);
      steps.push([node, Object.values(nodes).map((row) => [row.node, row.state])]);
      return { state: 'succeeded' as const, output: outputOf(node) };
    };
    const queue = createRunQueue({ pool: db.workers[0], now: clock.now });
    const { next } = workerProcess(0, fakeExecutors({ a: answer, b: answer }), {
      queue: {
        renew: (run, options) => {
          steps.push('renew');
          return queue.renew(run, options);
        },
      },
    });

    await next();

    const a = steps.findIndex((step) => Array.isArray(step) && step[0] === 'a');
    const b = steps.findIndex((step) => Array.isArray(step) && step[0] === 'b');
    expect(steps[a]).toEqual(['a', [['a', 'started']]]);
    expect(steps[b]).toEqual([
      'b',
      [
        ['a', 'succeeded'],
        ['b', 'started'],
      ],
    ]);
    expect(steps[a - 1]).toBe('renew');
    expect(steps[b - 1]).toBe('renew');
  });

  it('starts nothing and writes nothing when the lease is refused', async () => {
    const { runId } = await queued(chain(entity('a'), entity('b')));
    const state = { refused: false };
    const fakes = fakeExecutors({
      a: () => {
        state.refused = true;
        return { state: 'succeeded', output: outputOf('a') };
      },
    });
    const queue = createRunQueue({ pool: db.workers[0], now: clock.now });
    const { next } = workerProcess(0, fakes, {
      queue: {
        renew: (run, options) =>
          state.refused ? Promise.resolve(false) : queue.renew(run, options),
      },
    });

    await next();

    const { run, nodes } = await stored(runId);
    expect(fakes.names()).toEqual(['a']);
    expect(Object.keys(nodes)).toEqual(['a']);
    expect(run).toMatchObject({ state: 'running', attempts: 1, finished_at: null });
    expect(run.lease_id).not.toBeNull();
  });

  it('what an expression sees', async () => {
    const seen: unknown[] = [];
    const fakes = fakeExecutors({
      b: async ({ context }) => {
        const own = { callbackUrl: 'https://api.example.com/callback' };
        seen.push(await read(context, '.', { own, result: { status: 200 } }));
        seen.push(await read(context, '.workflowNodeRun'));
        return { state: 'succeeded', output: null };
      },
    });
    const launchedBy = { type: 'user', id: 'u-ana' };
    const { runId } = await queued(chain(entity('a'), webhook('b')), { launchedBy });

    await workerProcess(0, fakes).next();

    const { run, nodes } = await stored(runId);
    expect(run.state).toBe('succeeded');
    const node = { id: nodes['b']?.id, identifier: 'b', attempt: 1 };
    expect(seen).toEqual([
      {
        outputs: { trigger: { replicas: 3 }, a: outputOf('a') },
        workflow: { identifier: 'graph', title: 'Graph', version: 1 },
        workflowRun: {
          id: runId,
          createdAt: run.created_at.toISOString(),
          trigger: { identifier: 'form', type: 'manual' },
          launchedBy,
        },
        workflowNodeRun: { ...node, callbackUrl: 'https://api.example.com/callback' },
        result: { status: 200 },
      },
      node,
    ]);
    expect(fakes.of('b')[0]?.context.nodeRunId).toBe(node.id);
  });

  it('nobody launched the run of a schedule', async () => {
    const fakes = fakeExecutors({ a: reads('.workflowRun | [.launchedBy, .trigger.type]') });
    const { runId } = await queued(chain(entity('a')), { triggerType: 'schedule' });

    await workerProcess(0, fakes).next();

    expect((await stored(runId)).nodes['a']?.output).toEqual({ read: [null, 'schedule'] });
  });

  it('variables give another shape to the output', async () => {
    const variables = {
      link: 'https://ci.example.com/{{ .result.id }}',
      count: '{{ .result.id }}',
      by: '{{ .workflowNodeRun.identifier }}',
    };
    const fakes = fakeExecutors({
      a: { state: 'succeeded', output: { id: 7, noise: MARKER } },
      b: reads('.outputs.a.count'),
    });

    const { nodes } = await executed(chain({ ...webhook('a'), variables }, entity('b')), fakes);

    expect(nodes['a']?.output).toEqual({ link: 'https://ci.example.com/7', count: 7, by: 'a' });
    expect(nodes['b']?.output).toEqual({ read: 7 });
  });

  it('uses one jq for each run, and closes it, also when the run fails', async () => {
    const created: { closed: boolean }[] = [];
    const jqFactory = (): JqRunner => {
      const jq = createJqRunner();
      const state = { closed: false };
      created.push(state);
      return {
        ...jq,
        close: async () => {
          state.closed = true;
          await jq.close();
        },
      };
    };
    const definition = chain(webhook('a'), webhook('b'));

    await executed(definition, fakeExecutors({ a: reads('1'), b: reads('2') }), { jqFactory });
    expect(created).toEqual([{ closed: true }]);

    await executed(definition, fakeExecutors({ a: reads('1'), b: failure('refused') }), {
      jqFactory,
    });
    expect(created).toEqual([{ closed: true }, { closed: true }]);
  });

  it('a stored definition that does not parse fails the run', async () => {
    const fakes = fakeExecutors();

    const { run, nodes } = await executed({ nodes: MARKER }, fakes);

    expect(run).toMatchObject({ state: 'failed', reason: 'definition_invalid', failed_node: null });
    expect(run.finished_at).toBeInstanceOf(Date);
    expect(nodes).toEqual({});
    expect(fakes.names()).toEqual([]);
  });

  it('an error of the database rejects, and the run stays with its lease', async () => {
    const { runId } = await queued(chain(entity('a')));
    const down = () => Promise.reject(new Error('the database is down'));
    const pool = { connect: down, query: down } as unknown as Pool;
    const fakes = fakeExecutors();
    const { take, execute } = workerProcess(0, fakes, { store: createRunStore({ pool }) });
    const run = await take();

    await expect(execute(run)).rejects.toThrow('the database is down');

    expect((await stored(runId)).run).toMatchObject({
      state: 'running',
      attempts: 1,
      lease_id: run.leaseId,
      reason: null,
    });
    expect(fakes.names()).toEqual([]);
  });
});

describe('5.3 the graph decides what runs', () => {
  it('Two branches and a join: it executes once, after both, and reads both outputs', async () => {
    const fakes = fakeExecutors({ join: reads('[.outputs.a.from, .outputs.b.from]') });

    const { run, nodes } = await executed(TWO_BRANCHES, fakes);

    expect(run.state).toBe('succeeded');
    expect([...fakes.names()].slice(0, 2).sort()).toEqual(['a', 'b']);
    expect(fakes.names().slice(2)).toEqual(['join']);
    expect(nodes['join']?.output).toEqual({ read: ['a', 'b'] });
  });

  it('A branch that was not chosen: its nodes do not execute, and the common one does', async () => {
    const fakes = fakeExecutors({
      check: { state: 'succeeded', output: { outlet: 'yes' }, outlet: 'yes' },
    });
    const definition = graph(
      [
        trigger('form'),
        condition('check', 'yes', 'no'),
        webhook('a'),
        webhook('b'),
        webhook('join'),
      ],
      [
        link('form', 'check'),
        link('check', 'a', { sourceOutletIdentifier: 'yes' }),
        link('check', 'b', { sourceOutletIdentifier: 'no' }),
        link('a', 'join'),
        link('b', 'join'),
      ],
    );

    const { run, nodes } = await executed(definition, fakes);

    expect(run.state).toBe('succeeded');
    expect(fakes.names()).toEqual(['check', 'a', 'join']);
    expect(Object.keys(nodes).sort()).toEqual(['a', 'check', 'join']);
    expect(nodes['check']?.outlet).toBe('yes');
  });

  it('No outlet matches: that path ends and the run succeeds', async () => {
    const fakes = fakeExecutors({ check: { state: 'succeeded', output: {} } });
    const definition = graph(
      [trigger('form'), condition('check', 'yes'), webhook('a')],
      [link('form', 'check'), link('check', 'a', { sourceOutletIdentifier: 'yes' })],
    );

    const { run, nodes } = await executed(definition, fakes);

    expect(run).toMatchObject({ state: 'succeeded', failed_node: null });
    expect(fakes.names()).toEqual(['check']);
    expect(nodes['check']).toMatchObject({ state: 'succeeded', outlet: null });
  });

  it('A node fails: the run is failed, says which node, and nothing more starts', async () => {
    const request = { method: 'POST', status: 500 };
    const fakes = fakeExecutors({
      a: { state: 'failed', reason: 'refused', output: { status: 500 }, request },
    });

    const { run, nodes } = await executed(chain(webhook('a'), webhook('b')), fakes);

    expect(run).toMatchObject({ state: 'failed', reason: 'refused', failed_node: 'a' });
    expect(run.finished_at).toBeInstanceOf(Date);
    expect(fakes.names()).toEqual(['a']);
    expect(Object.keys(nodes)).toEqual(['a']);
    expect(nodes['a']).toMatchObject({
      state: 'failed',
      reason: 'refused',
      output: { status: 500, error: { reason: 'refused' } },
      request,
    });
    expect(nodes['a']?.finished_at).toBeInstanceOf(Date);
  });

  it('A failure that does not matter: the next node executes and can read the error', async () => {
    const fakes = fakeExecutors({ a: failure('refused'), b: reads('.outputs.a.error.reason') });

    const { run, nodes } = await executed(
      chain(webhook('a', { onFailure: 'continue' }), webhook('b')),
      fakes,
    );

    expect(run).toMatchObject({ state: 'succeeded', reason: null, failed_node: null });
    expect(nodes).toMatchObject({
      a: { state: 'failed', reason: 'refused' },
      b: { state: 'succeeded', output: { read: 'refused' } },
    });
  });

  it('a node can throw its failure', async () => {
    const fakes = fakeExecutors({
      a: () => {
        throw new NodeFailure('address_refused', { status: 0 });
      },
    });

    const { run, nodes, unexpected } = await executed(chain(webhook('a')), fakes);

    expect(run).toMatchObject({ state: 'failed', reason: 'address_refused', failed_node: 'a' });
    expect(nodes['a']?.output).toEqual({ status: 0, error: { reason: 'address_refused' } });
    expect(unexpected).toEqual([]);
  });

  it('an unexpected error is told to the worker, and its text is not stored', async () => {
    const error = new TypeError(MARKER);
    const fakes = fakeExecutors({ a: () => Promise.reject(error) });

    const { run, nodes, unexpected } = await executed(chain(webhook('a')), fakes);

    expect(run).toMatchObject({ state: 'failed', reason: 'internal_error', failed_node: 'a' });
    expect(nodes['a']).toMatchObject({ state: 'failed', reason: 'internal_error' });
    expect(unexpected).toEqual([error]);
    expect(JSON.stringify([run, nodes])).not.toContain(MARKER);
  });
});

describe('5.3 a run that waits', () => {
  it('holds no worker, and its two branches wait at the same time', async () => {
    const soon = after(clock.at, minutes(5));
    const late = after(clock.at, minutes(9));
    const fakes = fakeExecutors({ a: waitsUntil(late), b: waitsUntil(soon) });
    const definition = graph(
      [trigger('form'), webhook('a', ASYNC), webhook('b', ASYNC), webhook('join')],
      [link('form', 'a'), link('form', 'b'), link('a', 'join'), link('b', 'join')],
    );
    const startedAt = clock.at;

    const { runId, run, nodes } = await executed(definition, fakes);

    const waiting = { state: 'waiting', attempts: 0, lease_id: null, lease_until: null };
    expect(run).toMatchObject({ ...waiting, wait_until: soon, finished_at: null });
    expect(nodes).toMatchObject({
      a: { state: 'waiting', deadline: late, output: { accepted: true }, finished_at: null },
      b: { state: 'waiting', deadline: soon, request: { method: 'POST' } },
    });

    clock.at = after(clock.at, minutes(1));
    await db.report(nodes['b']?.id ?? '', REPORT);
    const { next } = workerProcess(1, fakes);
    await next();

    // The other one has no report, and its time did not end.
    expect(fakes.names().slice(2)).toEqual(['b (resumed)']);
    expect((await stored(runId)).run).toMatchObject({ ...waiting, wait_until: late });

    await db.report(nodes['a']?.id ?? '', REPORT);
    await next();

    expect(fakes.names().slice(3)).toEqual(['a (resumed)', 'join']);
    expect((await stored(runId)).run).toMatchObject({ state: 'succeeded', started_at: startedAt });
  });

  it('gives the report, the output and the deadline to the node that waited', async () => {
    const deadline = after(clock.at, minutes(5));
    const fakes = fakeExecutors({ a: waitsUntil(deadline), b: reads('.outputs.a.output.link') });
    const { runId, nodes } = await executed(chain(webhook('a', ASYNC), webhook('b')), fakes);

    await db.report(nodes['a']?.id ?? '', REPORT);
    await workerProcess(1, fakes).next();

    const [start, resume] = fakes.of('a');
    expect(resume?.waited).toEqual({ report: REPORT, output: { accepted: true }, deadline });
    expect(resume?.context.nodeRunId).toBe(start?.context.nodeRunId);
    expect((await stored(runId)).nodes).toMatchObject({
      a: { state: 'succeeded', output: REPORT },
      b: { state: 'succeeded', output: { read: REPORT.output.link } },
    });
  });

  it('A change during a run: it continues with the nodes of its version', async () => {
    const target = await db.workflow({
      version: 3,
      definition: chain(webhook('a', ASYNC), webhook('b')),
    });
    const runId = await db.run(target, { createdAt: clock.at, version: 3 });
    const fakes = fakeExecutors({
      a: waitsUntil(after(clock.at, minutes(5))),
      b: reads('.workflow.version'),
    });
    await workerProcess(0, fakes).next();
    expect((await stored(runId)).run.state).toBe('waiting');

    await db.addVersion(target, 4, chain(webhook('a', ASYNC)));
    await db.report((await stored(runId)).nodes['a']?.id ?? '', REPORT);
    await workerProcess(1, fakes).next();

    const { run, nodes } = await stored(runId);
    expect(run.state).toBe('succeeded');
    expect(fakes.names()).toEqual(['a', 'a (resumed)', 'b']);
    expect(nodes['b']?.output).toEqual({ read: 3 });
  });

  it('a report that arrives before the node is saved is not lost', async () => {
    const fakes = fakeExecutors({
      a: async ({ context }) => {
        await db.report(context.nodeRunId, REPORT);
        return waitsUntil(after(clock.at, minutes(5)));
      },
    });

    const { runId, run } = await executed(chain(webhook('a', ASYNC)), fakes);

    expect(run).toMatchObject({ state: 'queued', attempts: 0, lease_id: null });
    await workerProcess(1, fakes).next();
    expect(fakes.of('a')[1]?.waited?.report).toEqual(REPORT);
    expect((await stored(runId)).run.state).toBe('succeeded');
  });

  it.each([
    ['onTimeout: continue goes on', { onTimeout: 'continue' }, true],
    ['onTimeout: fail ends it', { onTimeout: 'fail' }, false],
    [
      'onFailure does not decide for a timeout',
      { onTimeout: 'fail', onFailure: 'continue' },
      false,
    ],
  ])('no report in time: %s', async (_name, config, goesOn) => {
    const deadline = after(clock.at, minutes(5));
    const fakes = fakeExecutors({ a: waitsUntil(deadline) });
    const definition = chain(webhook('a', { ...ASYNC, ...config }), webhook('b'));
    const { runId } = await executed(definition, fakes);

    clock.at = deadline;
    await workerProcess(1, fakes).next();

    const { run, nodes } = await stored(runId);
    expect(fakes.of('a')[1]?.waited).toEqual({ output: { accepted: true }, deadline });
    expect(nodes['a']).toMatchObject({ state: 'failed', reason: 'timeout' });
    expect(fakes.of('b')).toHaveLength(goesOn ? 1 : 0);
    expect(run).toMatchObject(
      goesOn
        ? { state: 'succeeded', reason: null }
        : { state: 'failed', reason: 'timeout', failed_node: 'a' },
    );
  });

  it('onTimeout does not decide for another failure', async () => {
    const fakes = fakeExecutors({ a: failure('refused') });

    const { run } = await executed(
      chain(webhook('a', { ...ASYNC, onTimeout: 'continue' }), webhook('b')),
      fakes,
    );

    expect(run).toMatchObject({ state: 'failed', reason: 'refused', failed_node: 'a' });
    expect(fakes.names()).toEqual(['a']);
  });

  it('a run that fails ends its nodes that still wait', async () => {
    const fakes = fakeExecutors({
      a: waitsUntil(after(clock.at, minutes(5))),
      b: failure('refused'),
    });
    const definition = graph(
      [trigger('form'), webhook('a', ASYNC), webhook('b')],
      [link('form', 'a'), link('form', 'b')],
    );

    const { run, nodes } = await executed(definition, fakes);

    expect(run).toMatchObject({ state: 'failed', reason: 'refused', failed_node: 'b' });
    expect(nodes).toMatchObject({
      a: { state: 'failed', reason: 'run_ended' },
      b: { state: 'failed', reason: 'refused' },
    });
    expect(nodes['a']?.finished_at).toBeInstanceOf(Date);
  });

  it('a report that nobody read is not kept when the run ends: it can have a secret', async () => {
    let waiting = '';
    const fakes = fakeExecutors({
      a: ({ context }) => {
        waiting = context.nodeRunId;
        return waitsUntil(after(clock.at, minutes(5)));
      },
      b: async () => {
        await db.report(waiting, REPORT);
        return failure('refused');
      },
    });
    const definition = graph(
      [trigger('form'), webhook('a', ASYNC), webhook('b')],
      [link('form', 'a'), link('form', 'b')],
    );

    const { nodes } = await executed(definition, fakes);

    expect(nodes['a']).toMatchObject({ state: 'failed', reason: 'run_ended', report: null });
  });
});

/** `node` never answers in the first worker, which dies. Returns once it was called. */
async function diesDuring(node: string, definition: Json) {
  const started = await queued(definition);
  const held = gate();
  const first = fakeExecutors({
    [node]: async () => {
      await held.pass();
      return { state: 'succeeded', output: { from: 'the first worker' } };
    },
  });
  const dying = workerProcess(0, first).next();
  // If it fails before it reaches the node, this is what the test shows.
  await Promise.race([held.reached, dying]);
  loseTheLease();
  return {
    ...started,
    first,
    /** The first worker was only slow, and it goes on now. */
    awake: async () => {
      held.open();
      await Promise.allSettled([dying]);
    },
  };
}

describe('5.3 a worker that dies', () => {
  it('A worker that dies between two nodes: another one executes the rest, and the first node not again', async () => {
    const { runId } = await queued(chain(webhook('a'), webhook('b'), webhook('c')));
    const held = gate();
    const state = { ended: false };
    const first = fakeExecutors({
      a: () => {
        state.ended = true;
        return { state: 'succeeded', output: outputOf('a') };
      },
    });
    const queue = createRunQueue({ pool: db.workers[0], now: clock.now });
    // It dies when it asks for its lease, after the first node and before the second.
    const dying = workerProcess(0, first, {
      queue: {
        renew: async (run, options) => {
          if (!state.ended) return queue.renew(run, options);
          await held.pass();
          return false;
        },
      },
    }).next();
    await Promise.race([held.reached, dying]);
    const between = await stored(runId);
    expect(between.nodes).toMatchObject({ a: { state: 'succeeded', output: outputOf('a') } });
    expect(Object.keys(between.nodes)).toEqual(['a']);

    loseTheLease();
    const second = fakeExecutors({ c: reads('[.outputs.a.from, .outputs.b.from]') });
    await workerProcess(1, second).next();

    const ended = await stored(runId);
    expect(first.names()).toEqual(['a']);
    expect(second.names()).toEqual(['b', 'c']);
    expect(ended.run).toMatchObject({ state: 'succeeded', started_at: between.run.started_at });
    expect(ended.nodes['a']).toEqual(between.nodes['a']);
    expect(ended.nodes['c']?.output).toEqual({ read: ['a', 'b'] });

    held.open();
    await Promise.allSettled([dying]);
    expect(await stored(runId)).toEqual(ended);
  });

  it('A worker that dies during a webhook: the node is failed with interrupted, and is sent once', async () => {
    const { runId, first, awake } = await diesDuring('a', chain(webhook('a'), webhook('b')));

    const second = fakeExecutors();
    await workerProcess(1, second).next();

    const ended = await stored(runId);
    expect(first.names()).toEqual(['a']);
    expect(second.names()).toEqual([]);
    expect(ended.run).toMatchObject({ state: 'failed', reason: 'interrupted', failed_node: 'a' });
    expect(ended.nodes['a']).toMatchObject({
      state: 'failed',
      reason: 'interrupted',
      output: { error: { reason: 'interrupted' } },
    });

    await awake();
    expect(await stored(runId), 'a worker that lost its run writes nothing').toEqual(ended);
    expect(first.names()).toEqual(['a']);
  });

  it('an interrupted webhook with onFailure: continue does not end the run', async () => {
    const { runId, awake } = await diesDuring(
      'a',
      chain(webhook('a', { onFailure: 'continue' }), webhook('b')),
    );

    const second = fakeExecutors({ b: reads('.outputs.a.error.reason') });
    await workerProcess(1, second).next();
    await awake();

    const { run, nodes } = await stored(runId);
    expect(second.names()).toEqual(['b']);
    expect(run.state).toBe('succeeded');
    expect(nodes['b']?.output).toEqual({ read: 'interrupted' });
  });

  it('a node that can repeat executes again, with the same id', async () => {
    const { runId, first, awake } = await diesDuring('a', chain(entity('a')));

    const second = fakeExecutors();
    await workerProcess(1, second).next();
    await awake();

    const { run, nodes } = await stored(runId);
    expect(second.names()).toEqual(['a']);
    expect(second.of('a')[0]?.context.nodeRunId).toBe(first.of('a')[0]?.context.nodeRunId);
    expect(run.state).toBe('succeeded');
    expect(nodes['a']).toMatchObject({ state: 'succeeded', attempt: 1, output: outputOf('a') });
  });

  it('a webhook whose report arrived continues with it, and is not interrupted', async () => {
    const { runId, first, awake } = await diesDuring('a', chain(webhook('a', ASYNC)));
    await db.report(first.of('a')[0]?.context.nodeRunId ?? '', REPORT);

    const second = fakeExecutors();
    await workerProcess(1, second).next();
    await awake();

    const { run, nodes } = await stored(runId);
    expect(second.names()).toEqual(['a (resumed)']);
    expect(second.of('a')[0]?.waited?.report).toEqual(REPORT);
    expect(run.state).toBe('succeeded');
    expect(nodes['a']).toMatchObject({ state: 'succeeded', output: REPORT });
  });

  it('a run that was lost tells its node, and writes nothing more', async () => {
    const { runId } = await queued(chain(entity('a'), entity('b')));
    const state = { refused: false };
    const fakes = fakeExecutors({
      a: async ({ context: { signal } }) => {
        await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => {
            resolve();
          });
          state.refused = true;
        });
        return { state: 'succeeded', output: outputOf('a') };
      },
    });
    const queue = createRunQueue({ pool: db.workers[0], now: clock.now });
    const { next } = workerProcess(0, fakes, {
      // So that the next renewal is soon.
      leaseMs: 2_000,
      queue: {
        renew: (run, options) =>
          state.refused ? Promise.resolve(false) : queue.renew(run, options),
      },
    });

    await Promise.allSettled([next()]);

    const { run, nodes } = await stored(runId);
    expect(fakes.names()).toEqual(['a']);
    expect(run).toMatchObject({ state: 'running', finished_at: null });
    expect(nodes).toMatchObject({ a: { state: 'started', output: null, finished_at: null } });
    expect(Object.keys(nodes)).toEqual(['a']);
  });
});

describe('5.3 a process that stops', () => {
  it('ends the node under way, gives the run back, and another worker continues it', async () => {
    const { runId } = await queued(chain(entity('a'), entity('b')));
    const held = gate();
    const aborted: boolean[] = [];
    const first = fakeExecutors({
      a: async ({ context }) => {
        await held.pass();
        aborted.push(context.signal.aborted);
        return { state: 'succeeded', output: outputOf('a') };
      },
    });
    const { next, stop } = workerProcess(0, first);
    const stopped = next();
    await Promise.race([held.reached, stopped]);

    stop();
    held.open();
    await stopped;

    expect(aborted, 'the node was not told to stop').toEqual([false]);
    expect(first.names()).toEqual(['a']);
    const { run, nodes } = await stored(runId);
    expect(run).toMatchObject({ state: 'queued', attempts: 0, lease_id: null, finished_at: null });
    expect(nodes).toMatchObject({ a: { state: 'succeeded', output: outputOf('a') } });

    const second = fakeExecutors();
    await workerProcess(1, second).next();
    expect(second.names()).toEqual(['b']);
    expect((await stored(runId)).run.state).toBe('succeeded');
  });
});

describe('5.5 runs that must not go on', () => {
  it('A run that ends the worker: its open nodes are closed, and the others continue', async () => {
    const definition = graph(
      [trigger('form'), webhook('a'), webhook('b', ASYNC), entity('c')],
      [link('form', 'a'), link('form', 'b'), link('form', 'c')],
    );
    const target = await db.workflow({ definition });
    const seed = { createdAt: clock.at, attempts: 2, leaseUntil: after(clock.at, -1) };
    const runId = await db.run(target, { ...seed, state: 'running' });
    await db.node(target, runId, 'a', { state: 'succeeded', output: outputOf('a') });
    await db.node(target, runId, 'b', { state: 'waiting', deadline: after(clock.at, 1_000) });
    await db.node(target, runId, 'c', { state: 'started' });
    const other = await queued(chain(entity('a')));
    await db.node(other, other.runId, 'a', { state: 'started' });
    const before = await stored(runId);
    const queue = createRunQueue({ pool: db.workers[0], now: clock.now });

    expect(await queue.failDied()).toMatchObject([{ id: runId }]);
    const conclusions = createConclusions({
      pool: db.app,
      workerPool: db.workers[0],
      now: clock.now,
    });
    expect(await conclusions.conclude({ id: runId, tenantId: target.tenantId })).toBe('concluded');

    const { run, nodes } = await stored(runId);
    expect(run).toMatchObject({ state: 'failed', reason: 'worker_died' });
    expect(nodes['a']).toEqual(before.nodes['a']);
    for (const node of ['b', 'c']) {
      expect(nodes[node]).toMatchObject({ state: 'failed', reason: 'worker_died' });
      expect(nodes[node]?.finished_at).toBeInstanceOf(Date);
    }
    expect((await stored(other.runId)).nodes['a']?.state).toBe('started');
    const fakes = fakeExecutors();
    await workerProcess(0, fakes).next();
    expect(fakes.names()).toEqual(['a']);
  });

  it('An organization that is being deleted: a run under way starts nothing more', async () => {
    const { runId, tenantId } = await queued(chain(webhook('a'), webhook('b')));
    const fakes = fakeExecutors({
      a: async () => {
        await db.deletionMarker(tenantId, 'pending');
        return { state: 'succeeded', output: outputOf('a') };
      },
    });

    await Promise.allSettled([workerProcess(0, fakes).next()]);

    expect(fakes.names()).toEqual(['a']);
    const { run, nodes } = await stored(runId);
    expect(run).toMatchObject({ state: 'running', finished_at: null });
    expect(Object.keys(nodes)).toEqual(['a']);
  });
});

describe('5.6 the limits', () => {
  it('One that never ends: its node fails after 5 seconds, and the runs of others continue', async () => {
    const slow = await queued(
      chain({ ...webhook('a'), variables: { never: `{{ ${ENDLESS} }}` } }, webhook('b')),
    );
    const slowFakes = fakeExecutors();
    const first = workerProcess(0, slowFakes);
    const taken = await first.take();
    expect(taken.id).toBe(slow.runId);
    const inside = await queued(chain(condition('check', 'yes')));
    const insideFakes = fakeExecutors({ check: reads(ENDLESS) });
    const second = workerProcess(0, insideFakes);
    const alsoTaken = await second.take();
    expect(alsoTaken.id).toBe(inside.runId);
    const ended: string[] = [];

    const startedAt = performance.now();
    const endless = Promise.all([
      first.execute(taken).then(() => ended.push('endless')),
      second.execute(alsoTaken).then(() => ended.push('endless')),
    ]);
    const other = await queued(chain(entity('a'), entity('b')));
    await workerProcess(1, fakeExecutors({ a: reads('.outputs.trigger.replicas') })).next();
    ended.push('other');
    await endless;
    const elapsed = performance.now() - startedAt;

    expect(ended).toEqual(['other', 'endless', 'endless']);
    expect((await stored(other.runId)).run.state).toBe('succeeded');
    expect(elapsed).toBeGreaterThan(4_000);
    for (const [runId, node] of [
      [slow.runId, 'a'],
      [inside.runId, 'check'],
    ] as const) {
      const { run, nodes } = await stored(runId);
      const failed = { state: 'failed', reason: 'expression_timeout' };
      expect(run).toMatchObject({ ...failed, failed_node: node });
      expect(nodes[node]).toMatchObject(failed);
    }
    expect(slowFakes.names()).toEqual(['a']);
  });

  it.each([
    ['fails', '.result.from.nope', 'expression_failed'],
    ['takes all the memory', ALL_THE_MEMORY, 'expression_out_of_memory'],
  ])('a variable that %s fails its node', async (_name, code, reason) => {
    const node = { ...webhook('a'), variables: { value: `{{ ${code} }}` } };

    const { run, nodes } = await executed(chain(node, webhook('b')), fakeExecutors());

    expect(run).toMatchObject({ state: 'failed', reason, failed_node: 'a' });
    expect(nodes['a']).toMatchObject({ state: 'failed', reason, output: { error: { reason } } });
  });

  it('An output that is too large: the node that gives more than 256 KiB fails', async () => {
    const tooLarge = { state: 'failed', reason: 'output_too_large' };
    // Two bytes are the quotes of its JSON.
    const largest = 'x'.repeat(256 * KIB - 2);
    const fits = await executed(
      chain(webhook('a')),
      fakeExecutors({ a: { state: 'succeeded', output: largest } }),
    );
    expect(fits.run.state).toBe('succeeded');
    expect(fits.nodes['a']?.output).toBe(largest);

    // The second one has fewer characters than bytes.
    for (const output of [`${largest}x`, 'é'.repeat(128 * KIB)]) {
      const fakes = fakeExecutors({ a: { state: 'succeeded', output } });
      const { run, nodes } = await executed(chain(webhook('a'), webhook('b')), fakes);
      expect(run).toMatchObject({ ...tooLarge, failed_node: 'a' });
      expect(nodes['a']).toMatchObject(tooLarge);
      expect(nodes['a']?.output).toEqual({ error: { reason: 'output_too_large' } });
      expect(fakes.names()).toEqual(['a']);
    }
  });

  it('An output that is too large: the node that takes the run over 4 MiB fails', async () => {
    const output = 'x'.repeat(100 * KIB);
    const { runId } = await queued(chain(webhook('a'), webhook('b')), {
      triggerOutput: { text: 'x'.repeat((4096 - 150) * KIB) },
    });
    const answer = { state: 'succeeded' as const, output };

    await workerProcess(0, fakeExecutors({ a: answer, b: answer })).next();

    const { run, nodes } = await stored(runId);
    const tooLarge = { state: 'failed', reason: 'output_too_large' };
    expect(nodes['a']?.state).toBe('succeeded');
    expect(nodes['b']).toMatchObject(tooLarge);
    expect(run).toMatchObject({ ...tooLarge, failed_node: 'b' });
  });

  it.each([
    ['a null character', 'a\u0000b'],
    ['half a pair', 'a\ud800b'],
  ])('an output with %s fails its node', async (_name, text) => {
    const fakes = fakeExecutors({ a: { state: 'succeeded', output: { text } } });

    const { run, nodes, unexpected } = await executed(chain(webhook('a')), fakes);

    const failed = { state: 'failed', reason: 'output_invalid' };
    expect(run).toMatchObject({ ...failed, failed_node: 'a' });
    expect(nodes['a']).toMatchObject({
      ...failed,
      output: { error: { reason: 'output_invalid' } },
    });
    expect(unexpected).toEqual([]);
  });
});
