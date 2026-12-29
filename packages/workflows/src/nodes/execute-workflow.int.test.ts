/**
 * Integration tests for task 5.2 of 055-workflow-approvals-and-composition (design D3, D4): the node
 * that calls another workflow, through `executeRun` with the real PostgreSQL and jq, and the real
 * conclusion of the runs. The scenarios are of "A workflow calls another" in `specs/workflows/spec.md`.
 */
import { createBlueprintService, createEntityService } from '@tayzu/catalog';
import { ExpressionError } from '@tayzu/expressions';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  ADMIN_PRINCIPAL,
  authz,
} from '../../../catalog/src/service/__fixtures__/authz-test-helpers.js';
import { randomTenantId } from '../../../catalog/src/service/__fixtures__/blueprint-test-helpers.js';
import { bootstrapSystemBlueprints } from '../../../catalog/src/service/system-blueprints.js';
import { graph, link, trigger, webhook, type Json } from '../definition/__fixtures__/definition.js';
import {
  after,
  type Answer,
  before,
  chain,
  fakeExecutors,
  minutes,
} from '../engine/__fixtures__/engine-world.js';
import { createRunQueue } from '../queue/run-queue.js';
import { createFormRunners } from '../service/form-runners.js';
import {
  type CausedSeed,
  type CompositionRun,
  type CompositionWorld,
  openCompositionWorld,
} from './__fixtures__/composition-world.js';
import { heldAtTheEnd, reads } from './__fixtures__/node-world.js';
import { createExecuteWorkflowExecutor } from './execute-workflow.js';

const CALLER = 'deploy';
const CALLED = 'create-environment';
const DAY = minutes(24 * 60);
const BREAKS: Answer = { state: 'failed', reason: 'http_status' };
const ENVIRONMENT = { link: 'https://build.example.com', name: 'test' };
/** What the next node reads, and how the run ends, after a failure of the node. */
const ON_FAILURE = [
  ['terminate', 'failed'],
  ['continue', 'succeeded'],
] as const;

let world: CompositionWorld;
const forms = createFormRunners();

beforeAll(async () => {
  world = await openCompositionWorld();
}, 120_000);
afterAll(async () => {
  await forms.close();
  await world.db.close();
});
beforeEach(async () => {
  await world.reset();
});

/** `form` -> `call` -> `next`. */
const calling = (config: Json = {}): Json =>
  chain(
    {
      identifier: 'call',
      config: {
        type: 'EXECUTE_WORKFLOW',
        workflowIdentifier: CALLED,
        triggerIdentifier: 'start',
        input: { name: 'test' },
        ...config,
      },
    },
    webhook('next'),
  );

/** `start`, that others call, -> `build`. It has two inputs, and gives a link and one of them. */
const callable = (config: Json = {}): Json =>
  graph(
    [
      {
        identifier: 'start',
        config: {
          type: 'WORKFLOW_TRIGGER',
          userInputs: {
            properties: {
              name: { type: 'string' },
              size: { type: 'integer', minimum: 1, default: 2 },
            },
            required: ['name'],
          },
          output: { link: '{{ .outputs.build.link }}', name: '{{ .outputs.trigger.name }}' },
          ...config,
        },
      },
      webhook('build'),
    ],
    [link('start', 'build')],
  );

interface Options extends CausedSeed {
  readonly tenantId?: string;
  /** Null: there is none. */
  readonly called?: Json | null;
  readonly answers?: Readonly<Record<string, Answer>>;
}

/** A queued run that calls, the workflow that it calls, and the worker of both. */
async function start(
  config: Json = {},
  { tenantId = randomTenantId(), called = callable(), answers, ...seed }: Options = {},
) {
  const caller = await world.publish(tenantId, CALLER, calling(config));
  const target = called === null ? undefined : await world.publish(tenantId, CALLED, called);
  const runId = await world.launch(caller, seed);
  const fakes = fakeExecutors({
    build: { state: 'succeeded', output: { link: ENVIRONMENT.link } },
    next: reads('.outputs.call'),
    ...answers,
  });
  const executor = createExecuteWorkflowExecutor({
    pool: world.db.app,
    forms,
    now: world.clock.now,
  });
  const executors = { ...fakes.executors, EXECUTE_WORKFLOW: executor };
  return {
    tenantId,
    caller,
    target,
    runId,
    fakes,
    executor,
    executors,
    turn: (worker?: 0 | 1) => world.turn(executors, worker),
    settle: () => world.settle(executors),
    stored: async () => {
      const { run, nodes } = await world.stored(runId);
      return { run, nodes, node: nodes['call'], next: nodes['next'] };
    },
    called: async (): Promise<readonly CompositionRun[]> =>
      (await world.runsOf(tenantId)).filter(({ workflow }) => workflow === CALLED),
  };
}

type Started = Awaited<ReturnType<typeof start>>;

/** The only run that was called. */
async function onlyCalled({ called }: Started): Promise<CompositionRun> {
  const [run, ...others] = await called();
  expect(others, 'it is called once').toEqual([]);
  if (run === undefined) throw new Error('no run was called');
  return run;
}

/** The node failed with this output, and the run did what `onFailure` says. */
async function expectFailed(
  { stored }: Started,
  output: { readonly error: { readonly reason: string } } & Json,
  end: 'failed' | 'succeeded' = 'failed',
): Promise<void> {
  const { run, node, next } = await stored();
  const { reason } = output.error;
  expect(node).toMatchObject({ state: 'failed', reason });
  expect(node?.output).toEqual(output);
  expect(run).toMatchObject(
    end === 'failed'
      ? { state: 'failed', reason, failed_node: 'call' }
      : { state: 'succeeded', reason: null, failed_node: null },
  );
  if (end === 'failed') expect(next).toBeUndefined();
  else expect(next?.output).toEqual(output);
}

describe('With its result (5.2)', () => {
  it('waits, and the next node reads the output that the trigger declares', async () => {
    const started = await start({ input: { name: 'env-{{ .outputs.trigger.replicas }}' } });
    await started.turn();

    const { run, node } = await started.stored();
    const called = await onlyCalled(started);
    const deadline = after(world.clock.at, DAY);
    expect(run).toMatchObject({ state: 'waiting', wait_until: deadline });
    expect(node).toMatchObject({ state: 'waiting', deadline });
    expect(called).toMatchObject({
      id: node?.id,
      state: 'queued',
      trigger: 'start',
      trigger_type: 'workflow',
      version: 1,
      output: null,
    });
    expect(called.trigger_output).toEqual({ name: 'env-3', size: 2 });

    await started.settle();

    const output = { link: ENVIRONMENT.link, name: 'env-3' };
    expect(await onlyCalled(started)).toMatchObject({ state: 'succeeded', output });
    const ended = await started.stored();
    expect(ended.run).toMatchObject({ state: 'succeeded', reason: null });
    expect(ended.node?.state).toBe('succeeded');
    expect(ended.node?.output).toEqual({
      workflowRunIdentifier: called.id,
      status: 'SUCCESS',
      ...output,
    });
    expect(ended.next?.output).toEqual(ended.node?.output);
    expect(started.fakes.names()).toEqual(['build', 'next']);
  });

  it('a trigger that declares no output gives only how it ended', async () => {
    const started = await start({}, { called: callable({ output: {} }) });
    await started.settle();

    const { node } = await started.stored();
    expect(node?.output).toEqual({ workflowRunIdentifier: node?.id, status: 'SUCCESS' });
  });

  it('with wait: false it goes on at once, whatever happens to the other', async () => {
    const started = await start({ wait: false }, { answers: { build: BREAKS } });
    await started.turn();

    const ended = await started.stored();
    const called = await onlyCalled(started);
    expect(called).toMatchObject({ id: ended.node?.id, state: 'queued' });
    expect(ended.run).toMatchObject({ state: 'succeeded' });
    expect(ended.node?.output).toEqual({ workflowRunIdentifier: called.id });
    expect(ended.next?.output).toEqual({ workflowRunIdentifier: called.id });

    await started.settle();

    expect(await onlyCalled(started)).toMatchObject({ state: 'failed', output: null });
    expect(await started.stored()).toEqual(ended);
  });

  it('one that ends before the caller waits is not lost', async () => {
    const started = await start();
    const first = heldAtTheEnd(started.executor);
    const calls = world.work({ ...started.executors, EXECUTE_WORKFLOW: first.executor });
    await Promise.race([first.reached, calls]);
    await started.turn(1);
    expect(await onlyCalled(started)).toMatchObject({ state: 'succeeded' });

    first.open();
    await calls;
    expect((await started.stored()).run).toMatchObject({ state: 'queued' });
    await started.settle();

    const { run, node } = await started.stored();
    expect(run).toMatchObject({ state: 'succeeded' });
    expect(node?.output).toEqual({
      workflowRunIdentifier: node?.id,
      status: 'SUCCESS',
      ...ENVIRONMENT,
    });
    expect(started.fakes.names()).toEqual(['build', 'next']);
  });
});

describe('whose the called run is (5.2)', () => {
  const ANA = { type: 'user', id: 'ana' };
  const AGENT = { type: 'agent', id: 'deployer' };

  it.each([
    ['who launched the first one, and who caused it', ANA, [AGENT, ANA]],
    ['nobody, when nobody did', undefined, undefined],
  ])('%s, with one more in the chain', async (_name, launchedBy, causedBy) => {
    const seed = {
      chain: 2,
      ...(launchedBy !== undefined && { launchedBy }),
      ...(causedBy !== undefined && { causedBy }),
    };
    const started = await start({}, seed);
    await started.turn();

    expect(await onlyCalled(started)).toMatchObject({
      launched_by_type: launchedBy?.type ?? null,
      launched_by_id: launchedBy?.id ?? null,
      caused_by: causedBy ?? null,
      chain: 3,
    });
  });

  it('it executes the current version', async () => {
    const started = await start();
    if (started.target === undefined) throw new Error('there is no workflow to call');
    await world.db.addVersion(started.target, 2, {
      ...callable({ output: { version: 'two' } }),
      identifier: CALLED,
    });
    await started.settle();

    expect(await onlyCalled(started)).toMatchObject({ version: 2, output: { version: 'two' } });
  });
});

describe('The called one fails (5.2)', () => {
  const failed = (id: string | undefined) => ({
    workflowRunIdentifier: id,
    status: 'FAILED',
    error: { reason: 'workflow_failed' },
  });

  it.each(ON_FAILURE)('with onFailure: %s the run is %s', async (onFailure, end) => {
    const started = await start({ onFailure }, { answers: { build: BREAKS } });
    await started.settle();

    const called = await onlyCalled(started);
    expect(called).toMatchObject({ state: 'failed', reason: 'http_status', output: null });
    await expectFailed(started, failed(called.id), end);
  });

  it('because its worker died twice', async () => {
    const started = await start();
    await started.turn();
    const { id } = await onlyCalled(started);
    await world.db.owner.query(
      `update workflow_run set state = 'running', attempts = 2, lease_id = gen_random_uuid(),
         lease_until = $2 where id = $1`,
      [id, before(world.clock.at, 1)],
    );
    const queue = createRunQueue({ pool: world.db.workers[0], now: world.clock.now });
    expect(await queue.failDied()).toMatchObject([{ id }]);

    const errors: unknown[] = [];
    await world.conclusions.round({
      signal: new AbortController().signal,
      onError: (error) => {
        errors.push(error);
      },
    });
    expect(errors).toEqual([]);
    await started.settle();

    expect(await onlyCalled(started)).toMatchObject({ state: 'failed', reason: 'worker_died' });
    await expectFailed(started, failed(id));
  });

  it.each([
    ['cannot be calculated', '{{ error("no") }}', 'expression_failed'],
    ['is too large', '{{ "a" * 300000 }}', 'output_too_large'],
  ])('because the output of its trigger %s', async (_name, value, reason) => {
    const started = await start({}, { called: callable({ output: { value } }) });
    await started.settle();

    const called = await onlyCalled(started);
    expect(called).toMatchObject({ state: 'failed', reason, output: null });
    // Its nodes did not fail.
    expect((await world.stored(called.id)).nodes['build']).toMatchObject({ state: 'succeeded' });
    await expectFailed(started, failed(called.id));
  });
});

describe('The one that called it (007 task 3.3)', () => {
  it.each(ON_FAILURE)(
    'the called one is cancelled: with onFailure: %s the run is %s',
    async (onFailure, end) => {
      const started = await start({ onFailure });
      await started.turn();
      const { id } = await onlyCalled(started);

      await world.db.cancel(id);
      await world.conclude();
      await started.settle();

      const output = {
        workflowRunIdentifier: id,
        status: 'CANCELLED',
        error: { reason: 'workflow_cancelled' },
      };
      await expectFailed(started, output, end);
      expect(await onlyCalled(started)).toMatchObject({ state: 'cancelled', concluded: true });
      expect((await started.stored()).run).toMatchObject({ cancelled_by_id: null });
    },
  );
});

describe('the time ends (5.2)', () => {
  it.each(ON_FAILURE)(
    'with onFailure: %s the run is %s, and the called one goes on',
    async (onFailure, end) => {
      const started = await start({ onFailure, timeoutMinutes: 5 });
      await started.turn();
      const { node } = await started.stored();
      const deadline = after(world.clock.at, minutes(5));
      expect(node?.deadline).toEqual(deadline);

      // The caller is older, so it is the one that this worker takes.
      world.clock.at = deadline;
      await started.turn(1);

      const { id } = await onlyCalled(started);
      const output = { workflowRunIdentifier: id, error: { reason: 'timeout' } };
      await expectFailed(started, output, end);
      const ended = await started.stored();
      expect(await onlyCalled(started)).toMatchObject({ state: 'queued' });

      await started.settle();

      expect(await onlyCalled(started)).toMatchObject({ state: 'succeeded', output: ENVIRONMENT });
      expect(await started.stored(), 'a late result changes nothing').toEqual(ended);
    },
  );
});

describe('A worker that dies while it calls (5.2)', () => {
  /** A worker that created the called run and says nothing more. */
  async function dying(config: Json = {}) {
    const started = await start(config);
    const first = heldAtTheEnd(started.executor);
    const work = world.work({ ...started.executors, EXECUTE_WORKFLOW: first.executor });
    await Promise.race([first.reached, work]);
    const { id } = await onlyCalled(started);
    const end = async (): Promise<void> => {
      first.open();
      await work;
    };
    return { ...started, id, end };
  }

  it.each([
    ['wait: true', { wait: true }, 'waiting', { status: 'SUCCESS', ...ENVIRONMENT }],
    ['wait: false', { wait: false }, 'succeeded', {}],
  ])('another one goes on, and there is one called run: %s', async (_name, config, state, more) => {
    const started = await dying(config);

    world.loseTheLease();
    await started.turn(1);
    const resumed = await started.stored();
    await started.end();

    expect(resumed.run).toMatchObject({ state });
    expect(await started.stored(), 'the first worker changes nothing').toEqual(resumed);
    await started.settle();
    const { run, node } = await started.stored();
    expect(run).toMatchObject({ state: 'succeeded' });
    expect(node?.output).toEqual({ workflowRunIdentifier: started.id, ...more });
    expect(await onlyCalled(started)).toMatchObject({ id: started.id, state: 'succeeded' });
    expect(started.fakes.names().filter((name) => name === 'build')).toHaveLength(1);
  });

  it('also when the called one ended before another worker came', async () => {
    const started = await dying();
    await started.turn(1);
    expect(await onlyCalled(started)).toMatchObject({ id: started.id, state: 'succeeded' });

    world.loseTheLease();
    await started.turn(1);
    await started.end();

    const { run, node } = await started.stored();
    expect(run).toMatchObject({ state: 'succeeded' });
    expect(node?.output).toEqual({
      workflowRunIdentifier: started.id,
      status: 'SUCCESS',
      ...ENVIRONMENT,
    });
    expect(await onlyCalled(started)).toMatchObject({ id: started.id });
  });
});

describe('what cannot be called (5.2)', () => {
  /** The node failed, and nothing was created. */
  async function expectNotCalled(
    started: Started,
    reason: string,
    end?: 'succeeded',
  ): Promise<void> {
    await expectFailed(started, { error: { reason } }, end);
    expect(await started.called()).toEqual([]);
  }

  it.each([
    ['is not published', callable({ published: false })],
    ['does not exist any more', null],
    [
      'has no trigger with that name any more',
      graph(
        [{ identifier: 'other', config: { type: 'WORKFLOW_TRIGGER' } }, webhook('build')],
        [link('other', 'build')],
      ),
    ],
    [
      'has a manual trigger with that name',
      graph([trigger('start'), webhook('build')], [link('start', 'build')]),
    ],
  ])('one that %s', async (_name, called) => {
    const started = await start({ input: {} }, { called });
    await started.turn();

    await expectNotCalled(started, 'workflow_not_available');
  });

  it('one of another organization looks as if it did not exist', async () => {
    const other = randomTenantId();
    await world.publish(other, CALLED, callable());
    const started = await start({}, { called: null });
    await started.turn();

    await expectNotCalled(started, 'workflow_not_available');
    expect(await world.runsOf(other)).toEqual([]);
  });

  it('with onFailure: continue the next node reads why', async () => {
    const started = await start({ onFailure: 'continue' }, { called: null });
    await started.turn();

    await expectNotCalled(started, 'workflow_not_available', 'succeeded');
  });

  it.each([
    ['one that is required is not there', {}],
    ['one of another type', { name: 7 }],
    ['one over its limits', { name: 'test', size: 0 }],
    ['one that the trigger does not have', { name: 'test', other: 'x' }],
    ['one that came out empty', { name: '{{ .outputs.trigger.nothing }}' }],
  ])('Inputs that are wrong: %s', async (_name, input) => {
    const started = await start({ input });
    await started.turn();

    await expectNotCalled(started, 'input_invalid');
  });

  it('an expression of the inputs that fails', async () => {
    const started = await start({ input: { name: '{{ error("no") }}' } });
    await started.turn();

    await expectNotCalled(started, 'expression_failed');
  });

  it('Inputs that are wrong: what they name must exist in the catalog', async () => {
    const tenantId = randomTenantId();
    const pool = world.db.app;
    const admin = {
      tenantId,
      actor: { type: 'user', id: 'admin-1' },
      principal: ADMIN_PRINCIPAL,
    };
    await bootstrapSystemBlueprints({ pool, authz }, tenantId);
    await createBlueprintService({ pool, authz }).create(admin, {
      identifier: 'service',
      title: { en: 'Service' },
      schema: { properties: {}, required: [] },
    });
    await createEntityService({ pool, authz }).create(admin, {
      blueprint: 'service',
      identifier: 'api',
      title: 'Api',
      spec: { properties: {}, relations: {} },
    });
    const properties = {
      services: {
        type: 'array',
        items: { type: 'string', format: 'entity', blueprint: 'service' },
      },
      team: { type: 'string', format: 'team' },
    };
    const called = callable({ userInputs: { properties }, output: {} });
    const [first, second] = [{ services: ['api', 'gone'] }, { services: ['api'], team: 'gone' }];

    const started = await start({ input: first }, { tenantId, called });
    await started.turn();
    await expectNotCalled(started, 'input_invalid');

    for (const [input, count] of [
      [second, 0],
      [{ services: ['api'] }, 1],
    ] as const) {
      const definition = { ...calling({ input }), identifier: CALLER };
      const version = count + 2;
      await world.db.addVersion(started.caller, version, definition);
      const runId = await world.launch(started.caller, { version });
      await started.turn();
      const { run } = await world.stored(runId);
      expect(run.reason).toBe(count === 0 ? 'input_invalid' : null);
      expect(await started.called()).toHaveLength(count);
    }
  });

  it.each([
    ['1,000 are in the queue', 'queued', 1_000],
    ['5,000 wait', 'waiting', 5_000],
  ] as const)('one more when %s', async (_name, state, limit) => {
    const started = await start();
    const { tenantId } = started;
    const filler = await world.db.workflow({ tenantId, identifier: 'filler' });
    // No worker takes them.
    const later = after(world.clock.at, DAY);
    await world.db.runs(filler, limit, { state, createdAt: later, waitUntil: after(later, DAY) });
    await started.turn();
    await expectNotCalled(started, 'queue_full');

    await world.db.owner.query(
      `delete from workflow_run where id = (select id from workflow_run
        where workflow_id = $1 limit 1)`,
      [filler.workflowId],
    );
    const next = await world.launch(started.caller);
    await started.turn();
    expect((await world.stored(next)).run).toMatchObject({ state: 'waiting' });
    await onlyCalled(started);
  });
});

describe('Two that call each other (5.2)', () => {
  /** `form` and `start` lead to `call`, which calls the other one. */
  const callsBack = (other: string, wait: boolean): Json =>
    graph(
      [
        trigger('form'),
        { identifier: 'start', config: { type: 'WORKFLOW_TRIGGER' } },
        {
          identifier: 'call',
          config: {
            type: 'EXECUTE_WORKFLOW',
            workflowIdentifier: other,
            triggerIdentifier: 'start',
            wait,
          },
        },
      ],
      [link('form', 'call'), link('start', 'call')],
    );

  it.each([
    ['that wait: each one fails because of the next', true, 'workflow_failed'],
    ['that do not wait: only the last one fails', false, null],
  ])('the chain ends at its limit, with two %s', async (_name, wait, reason) => {
    const tenantId = randomTenantId();
    const ping = await world.publish(tenantId, 'ping', callsBack('pong', wait));
    await world.publish(tenantId, 'pong', callsBack('ping', wait));
    await world.launch(ping);

    await world.settle({
      EXECUTE_WORKFLOW: createExecuteWorkflowExecutor({
        pool: world.db.app,
        forms,
        now: world.clock.now,
      }),
    });

    const runs = await world.runsOf(tenantId);
    expect(runs.map((run) => [run.workflow, run.chain, run.reason])).toEqual([
      ['ping', 0, reason],
      ['pong', 1, reason],
      ['ping', 2, reason],
      ['pong', 3, reason],
      ['ping', 4, 'chain_too_long'],
    ]);
    const last = runs.at(-1);
    expect(last).toMatchObject({ state: 'failed', failed_node: 'call' });
    expect((await world.stored(last?.id ?? '')).nodes['call']?.output).toEqual({
      error: { reason: 'chain_too_long' },
    });
  });
});

describe('The form of the one that is called (010, 4.3)', () => {
  it('with too many forms at once, the inputs are not to blame', async () => {
    const userInputs = { properties: { name: { type: 'string', default: { jqQuery: '"x"' } } } };
    const started = await start({ input: {} }, { called: callable({ userInputs, output: {} }) });
    const full = createExecuteWorkflowExecutor({
      pool: world.db.app,
      forms: { ...forms, use: () => Promise.reject(new ExpressionError('busy')) },
      now: world.clock.now,
    });
    await world.turn({ ...started.executors, EXECUTE_WORKFLOW: full });

    await expectFailed(started, { error: { reason: 'expression_timeout' } });
    expect(await started.called()).toEqual([]);
  });

  const query = (jqQuery: string): Json => ({ jqQuery });
  const NAME = { type: 'string' };
  const withForm = (userInputs: Json) => callable({ userInputs, output: {} });

  async function expectRefused(started: Started): Promise<void> {
    await started.turn();
    await expectFailed(started, { error: { reason: 'input_invalid' } });
    expect(await started.called()).toEqual([]);
  }

  it('is evaluated with no email, and the run gets its default', async () => {
    const properties = {
      name: NAME,
      caller: { type: 'string', default: query('del(.form) | tojson') },
      title: { type: 'string', default: query('.form.name + "!"') },
      hidden: { type: 'string', default: 'x', visible: query('.form.name != "test"') },
    };
    const order = ['name', 'caller', 'title', 'hidden'];
    const called = withForm({ properties, order, required: ['hidden'] });
    const started = await start({}, { called, launchedBy: { type: 'user', id: 'ana' } });
    await started.turn();

    expect((await onlyCalled(started)).trigger_output).toEqual({
      name: 'test',
      caller: '{"trigger":{"by":{"user":{"email":null}}}}',
      title: 'test!',
    });
  });

  it.each<[string, Json, Json]>([
    [
      'a rule that is not met',
      {
        properties: { name: NAME },
        validations: [{ constraint: '.form.name != "test"', message: 'Not a test' }],
      },
      {},
    ],
    [
      'an input that is hidden and is sent',
      { properties: { name: NAME, note: { ...NAME, visible: query('.form.name != "test"') } } },
      { note: 'x' },
    ],
    [
      'an expression that fails',
      { properties: { name: NAME, note: { ...NAME, default: query('error("no")') } } },
      {},
    ],
  ])('Inputs that are wrong: %s', async (_name, userInputs, more) => {
    await expectRefused(
      await start({ input: { name: 'test', ...more } }, { called: withForm(userInputs) }),
    );
  });

  /** An organization where the service `api` is of the team `platform`. */
  async function withService(): Promise<string> {
    const tenantId = randomTenantId();
    const pool = world.db.app;
    const admin = { tenantId, actor: { type: 'user', id: 'ana' }, principal: ADMIN_PRINCIPAL };
    await bootstrapSystemBlueprints({ pool, authz }, tenantId);
    await createBlueprintService({ pool, authz }).create(admin, {
      identifier: 'service',
      title: { en: 'Service' },
      schema: { properties: {}, required: [] },
      relations: { ownerTeam: { title: { en: 'Owner team' }, target: '_team' } },
    });
    const entities = createEntityService({ pool, authz });
    for (const [blueprint, identifier, relations] of [
      ['_team', 'platform', {}],
      ['service', 'api', { ownerTeam: 'platform' }],
    ] as const) {
      const spec = { properties: {}, relations };
      // Only the platform writes a team.
      const by = { ...admin, actor: { type: 'system', id: 'seed' } };
      await entities.create(by, { blueprint, identifier, title: identifier, spec });
    }
    return tenantId;
  }

  it.each<[string, Json, boolean]>([
    ['a service that passes', { operator: '=', value: 'platform' }, true],
    ['one that does not', { operator: '=', value: 'payments' }, false],
    [
      'a contextual value, which matches nothing',
      { operator: 'in', value: { context: 'userTeams', property: '$identifier' } },
      false,
    ],
  ])('its filter runs as the system: %s', async (_name, rule, passes) => {
    const tenantId = await withService();
    const service = {
      type: 'string',
      format: 'entity',
      blueprint: 'service',
      dataset: { combinator: 'and', rules: [{ property: '$team', ...rule }] },
    };
    const started = await start(
      { input: { service: 'api' } },
      {
        tenantId,
        called: withForm({ properties: { service } }),
        launchedBy: { type: 'user', id: 'ana' },
      },
    );
    if (!passes) return expectRefused(started);
    await started.turn();
    expect((await onlyCalled(started)).trigger_output).toEqual({ service: 'api' });
  });
});
