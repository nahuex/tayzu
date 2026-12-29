/**
 * Integration tests for tasks 3.2 and 3.3 of 007-workflow-runs-and-execution (design D1): the worker
 * obeys who cancels a run, and what follows its end. The scenarios are of "A run can be cancelled" in
 * `specs/workflows/spec.md`.
 *
 * What the operation leaves in the rows is written by `askToCancel` and `cancel`. The operation itself
 * is of task 3.1, and here it only runs at the same time as another one.
 */
// First: it registers the telemetry before the instruments exist.
import { harness, logs, sumBy } from '../telemetry/__fixtures__/exported.js';

import { createBlueprintService } from '@tayzu/catalog';
import { createJqRunner } from '@tayzu/expressions';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  ADMIN_PRINCIPAL,
  authz,
} from '../../../catalog/src/service/__fixtures__/authz-test-helpers.js';
import { randomTenantId } from '../../../catalog/src/service/__fixtures__/blueprint-test-helpers.js';
import { bootstrapSystemBlueprints } from '../../../catalog/src/service/system-blueprints.js';
import { storeReport } from '../callbacks/store-report.js';
import { graph, link, trigger, webhook, type Json } from '../definition/__fixtures__/definition.js';
import {
  approver,
  ask,
  type CompositionRun,
  type CompositionWorld,
  openCompositionWorld,
  whenApproved,
} from '../nodes/__fixtures__/composition-world.js';
import { createExecuteWorkflowExecutor } from '../nodes/execute-workflow.js';
import { inputExecutor } from '../nodes/input.js';
import { createRunQueue } from '../queue/run-queue.js';
import { createWorkflowInputService } from '../service/workflow-inputs.js';
import { createFormRunners } from '../service/form-runners.js';
import { createWorkflowService } from '../service/workflows.js';
import { startedBy } from '../triggers/__fixtures__/trigger-world.js';
import { onRunEnd } from './__fixtures__/conclusion-world.js';
import {
  after,
  type Answer,
  before,
  CANCELLER,
  chain,
  entity,
  fakeExecutors,
  gate,
  minutes,
  outputOf,
  type SeededWorkflow,
  waitsUntil,
} from './__fixtures__/engine-world.js';
import type { NodeResult } from './node-executor.js';

/** `unknown` inputs, as those of the other tests of the service. */
interface CancelsRuns {
  readonly cancelRun: (context: unknown, input: unknown) => Promise<unknown>;
}

const FAILS: NodeResult = { state: 'failed', reason: 'http_status' };
const ANA = { type: 'user', id: 'ana' };
const REPORT = { status: 'SUCCESS' } as const;
/** How a run that was cancelled ends, whoever had it. */
const CANCELLED = {
  state: 'cancelled',
  reason: null,
  failed_node: null,
  output: null,
  wait_until: null,
  lease_id: null,
  lease_until: null,
  finished_at: expect.any(Date) as unknown,
  cancelled_by_type: CANCELLER.type,
  cancelled_by_id: CANCELLER.id,
  cancel_requested_at: expect.any(Date) as unknown,
};
const CLOSED = {
  state: 'failed',
  reason: 'run_cancelled',
  report: null,
  finished_at: expect.any(Date) as unknown,
};

const jq = createJqRunner();
let world: CompositionWorld;

beforeAll(async () => {
  world = await openCompositionWorld();
}, 120_000);
afterAll(async () => {
  await Promise.all([world.db.close(), jq.close()]);
});
beforeEach(async () => {
  await world.reset();
  await harness().reset();
});

const later = (): Date => after(world.clock.at, minutes(60));

/** The run of `definition` stops in its step `a`, and somebody cancels it before `a` ends. */
async function cancelledDuring(definition: Json, a: () => NodeResult, others = {}) {
  const { runId } = await world.queued(definition);
  const step = gate();
  const held: Answer = async () => {
    await step.pass();
    return a();
  };
  const fakes = fakeExecutors({ a: held, ...others });
  const work = world.work(fakes.executors);
  await Promise.race([step.reached, work]);
  await world.db.askToCancel(runId);
  return {
    runId,
    fakes,
    nodeId: async () => (await world.db.nodesOf(runId))['a']?.id ?? '',
    end: async () => {
      step.open();
      await work;
      return world.stored(runId);
    },
  };
}

/** `form` leads to both. */
const branches = (a: Json, b: Json): Json =>
  graph([trigger('form'), a, b], [link('form', 'a'), link('form', 'b')]);

describe('the worker obeys (3.2)', () => {
  it('During a step: its result is saved, the next step does not start, and the run is cancelled', async () => {
    const { fakes, end } = await cancelledDuring(chain(webhook('a'), webhook('b')), () => ({
      state: 'succeeded',
      output: outputOf('a'),
    }));

    const { run, nodes } = await end();

    expect(run).toMatchObject({ ...CANCELLED, concluded: false });
    expect(nodes).toMatchObject({ a: { state: 'succeeded', reason: null, output: outputOf('a') } });
    expect(Object.keys(nodes)).toEqual(['a']);
    expect(fakes.names()).toEqual(['a']);
    expect(await sumBy('tayzu.workflows.runs', 'tayzu.workflow.outcome')).toEqual({ cancelled: 1 });
    expect(logs('workflows.run_failed')).toEqual([]);
  });

  it('before it waits: it does not wait, and a report that already came is not kept', async () => {
    const { nodeId, end } = await cancelledDuring(
      chain(webhook('a', { synchronized: false }), webhook('b')),
      () => waitsUntil(later()),
    );
    await world.db.report(await nodeId(), REPORT);

    const { run, nodes } = await end();

    expect(run).toMatchObject(CANCELLED);
    expect(nodes).toMatchObject({ a: CLOSED });
    expect(Object.keys(nodes)).toEqual(['a']);
  });

  it('One that ends well in the meantime is completed', async () => {
    const { end } = await cancelledDuring(chain(webhook('a')), () => ({
      state: 'succeeded',
      output: null,
    }));

    expect((await end()).run).toMatchObject({
      state: 'succeeded',
      reason: null,
      cancelled_by_id: CANCELLER.id,
    });
  });

  it('One that fails in the meantime is cancelled, and its step says why it failed', async () => {
    const definition = branches(webhook('a'), webhook('b', { synchronized: false }));
    // `b` waits already: it is before `a` in the graph.
    const nodes = definition['nodes'] as Json[];
    const { end } = await cancelledDuring(
      { ...definition, nodes: [nodes[0], nodes[2], nodes[1]] },
      () => FAILS,
      { b: waitsUntil(later()) },
    );

    const ended = await end();

    expect(ended.run).toMatchObject(CANCELLED);
    expect(ended.nodes).toMatchObject({
      a: { state: 'failed', reason: 'http_status', output: { error: { reason: 'http_status' } } },
      b: CLOSED,
    });
    expect(logs('workflows.run_failed')).toEqual([]);
  });

  /** Its worker died with a step under way, and another one has a report. */
  async function abandoned(attempts: number) {
    const definition = branches(entity('a'), webhook('b', { synchronized: false }));
    const { runId, ...target } = await world.queued(definition, {
      state: 'running',
      attempts,
      leaseUntil: before(world.clock.at, 1),
    });
    await world.db.node(target, runId, 'a', { state: 'started' });
    const waits = await world.db.node(target, runId, 'b', { state: 'waiting', deadline: later() });
    await world.db.report(waits, REPORT);
    await world.db.askToCancel(runId);
    return { ...target, runId };
  }

  it('A worker that dies: the next one starts nothing and goes on with nothing', async () => {
    const { runId } = await abandoned(1);
    const fakes = fakeExecutors();

    await world.work(fakes.executors, 1);

    expect(fakes.names()).toEqual([]);
    const { run, nodes } = await world.stored(runId);
    expect(run).toMatchObject(CANCELLED);
    expect(nodes).toMatchObject({ a: CLOSED, b: CLOSED });
  });

  it('two workers that die: the run is cancelled and not failed, and its steps are closed', async () => {
    const { runId, tenantId } = await abandoned(2);
    const queue = createRunQueue({ pool: world.db.workers[0], now: world.clock.now });

    expect(await queue.failDied()).toEqual([
      { id: runId, tenantId, triggerType: 'manual', state: 'cancelled' },
    ]);
    await world.conclude();

    const { run, nodes } = await world.stored(runId);
    expect(run).toMatchObject({ ...CANCELLED, concluded: true });
    expect(nodes).toMatchObject({ a: CLOSED, b: CLOSED });
  });
});

describe('at the same time as who cancels (3.2)', () => {
  const inputs = () => createWorkflowInputService({ pool: world.db.app, authz });

  async function setUp() {
    const tenantId = randomTenantId();
    await bootstrapSystemBlueprints({ pool: world.db.app, authz }, tenantId);
    const pool = world.db.app;
    const blueprints = createBlueprintService({ pool, authz });
    const service = createWorkflowService({
      pool,
      authz,
      blueprints,
      jq,
      forms: createFormRunners(),
    });
    const { cancelRun } = service as unknown as CancelsRuns;
    const admin = {
      tenantId,
      actor: { type: 'user', id: CANCELLER.id },
      principal: ADMIN_PRINCIPAL,
    };
    return { tenantId, cancel: (run: string) => cancelRun(admin, { run }) };
  }

  /** Whoever is first, the run is cancelled, and nothing is left to do. */
  async function expectCancelled(runId: string, node: string): Promise<void> {
    const { run, nodes } = await world.stored(runId);
    expect(run).toMatchObject(CANCELLED);
    expect(nodes[node]).toMatchObject(CLOSED);
    expect(Object.keys(nodes)).toEqual([node]);
    world.tick();
    const queue = createRunQueue({ pool: world.db.workers[0], now: world.clock.now });
    expect(await queue.take({ leaseMs: 1_000, perTenant: 100 })).toBeNull();
  }

  it('A report that comes late, or at the same time', async () => {
    const { tenantId, cancel } = await setUp();
    const definition = chain(webhook('a', { synchronized: false }), webhook('b'));
    const target = await world.publish(tenantId, 'job', definition);
    for (let count = 0; count < 5; count += 1) {
      const runId = await world.launch(target);
      await world.turn(fakeExecutors({ a: waitsUntil(later()) }).executors);
      const nodeRunId = (await world.db.nodesOf(runId))['a']?.id ?? '';
      const report = () =>
        storeReport(
          world.db.app,
          { tenantId, runId, nodeRunId, expiresAt: later() },
          { ...REPORT, output: { count } },
        );

      await Promise.all(count % 2 === 0 ? [cancel(runId), report()] : [report(), cancel(runId)]);

      await expectCancelled(runId, 'a');
      expect(await report(), 'it is late').toBe(false);
      await expectCancelled(runId, 'a');
    }
    // No worker ends them, and they count.
    expect(await sumBy('tayzu.workflows.runs', 'tayzu.workflow.outcome')).toEqual({ cancelled: 5 });
  });

  it('One that waits for people: the answer that decides at the same time, and one after it', async () => {
    const { tenantId, cancel } = await setUp();
    const one = {
      outlets: [{ evaluationMethod: 'button', identifier: 'approve', numOfResponders: 1 }],
    };
    const target = await world.publish(
      tenantId,
      'deploy',
      graph([trigger('form'), ask(one), webhook('b')], [link('form', 'ask'), whenApproved('b')]),
    );
    for (let count = 0; count < 5; count += 1) {
      const runId = await world.launch(target);
      await world.turn({ INPUT: inputExecutor });
      const request = (await world.db.nodesOf(runId))['ask']?.id ?? '';
      const respond = (id: string) =>
        inputs().respond(approver(tenantId, id), { request, button: 'approve' });
      const answering = respond('luis').then(
        () => 'decided',
        (error: unknown) => (error as { readonly code: unknown }).code,
      );

      const [, answered] = await Promise.all([cancel(runId), answering]);

      expect(['decided', 'WORKFLOW_INPUT_CLOSED']).toContain(answered);
      await expectCancelled(runId, 'ask');
      await expect(respond('eva')).rejects.toMatchObject({ code: 'WORKFLOW_INPUT_CLOSED' });
    }
  });

  it('a worker that takes it: no step starts after the answer', async () => {
    const { tenantId, cancel } = await setUp();
    const target = await world.publish(tenantId, 'job', chain(webhook('a'), webhook('b')));
    for (let count = 0; count < 5; count += 1) {
      const runId = await world.launch(target);
      world.tick();
      const step = gate();
      const fakes = fakeExecutors({
        a: async () => {
          await step.pass();
          return { state: 'succeeded', output: null };
        },
      });

      const cancelling = cancel(runId).finally(step.open);
      // It finds no run when it is late.
      const working = world.work(fakes.executors).catch((error: unknown) => {
        expect(error).toMatchObject({ message: 'no run was taken' });
      });
      await Promise.all([cancelling, working]);

      expect(await world.db.runRow(runId)).toMatchObject(CANCELLED);
      expect(fakes.names()).not.toContain('b');
    }
  });
});

describe('what follows it (3.3)', () => {
  const call = (identifier: string, workflow: string, wait = true): Json => ({
    identifier,
    config: {
      type: 'EXECUTE_WORKFLOW',
      workflowIdentifier: workflow,
      triggerIdentifier: 'start',
      ...(!wait && { wait }),
    },
  });
  /** `start`, that others call, leads to `node`. */
  const callable = (node: Json): Json =>
    graph(
      [{ identifier: 'start', config: { type: 'WORKFLOW_TRIGGER' } }, node],
      [link('start', node['identifier'] as string)],
    );

  /** `top` calls `middle` and waits, `middle` calls `low` and waits, and `top` calls `free` twice. */
  async function composed() {
    const tenantId = randomTenantId();
    const wait = webhook('job', { synchronized: false });
    await world.publish(tenantId, 'free', callable(wait));
    await world.publish(tenantId, 'low', callable(wait));
    await world.publish(tenantId, 'middle', callable(call('call', 'low')));
    const top = await world.publish(
      tenantId,
      'top',
      chain(call('ended', 'free', false), call('died', 'free', false), call('call', 'middle')),
    );
    const runId = await world.launch(top, { launchedBy: ANA, causedBy: [ANA] });
    const EXECUTE_WORKFLOW = createExecuteWorkflowExecutor({
      pool: world.db.app,
      now: world.clock.now,
    });
    const { executors } = fakeExecutors({ job: () => waitsUntil(later()) });
    const all = { ...executors, EXECUTE_WORKFLOW };
    const named = async (name: string): Promise<readonly CompositionRun[]> =>
      (await world.runsOf(tenantId)).filter(({ workflow }) => workflow === name);
    return { runId, named, turn: () => world.turn(all), settle: () => world.settle(all) };
  }

  it('With a run that it called: over two levels, and not those that it does not wait for', async () => {
    const { runId, named, settle } = await composed();
    await settle();
    expect(await named('low')).toMatchObject([{ state: 'waiting' }]);
    // As if its worker died after the call: this step was open too, but it does not wait.
    await world.db.owner.query(
      `update workflow_node_run set state = 'started', finished_at = null
        where run_id = $1 and node = 'died'`,
      [runId],
    );

    await world.db.cancel(runId);
    await world.conclude();

    for (const name of ['top', 'middle', 'low']) {
      const [run, ...others] = await named(name);
      expect(others).toEqual([]);
      expect(run, name).toMatchObject({
        ...CANCELLED,
        concluded: true,
        // They cannot approve what starts because of it.
        caused_by: [ANA, CANCELLER],
      });
    }
    // `middle` and `low`: the test itself cancelled the first one.
    expect(await sumBy('tayzu.workflows.runs', 'tayzu.workflow.outcome')).toMatchObject({
      cancelled: 2,
    });
    const [low] = await named('low');
    expect(await world.db.nodesOf(low?.id ?? '')).toMatchObject({ job: CLOSED });
    const untouched = { state: 'waiting', cancelled_by_id: null, cancel_requested_at: null };
    expect(await named('free')).toMatchObject([untouched, untouched]);
  });

  it.each([
    ['in the queue is cancelled at once', 'queued', CANCELLED],
    [
      'under way is only asked to stop',
      'running',
      { state: 'running', finished_at: null, cancelled_by_id: CANCELLER.id },
    ],
    [
      'that ended in the meantime does not change',
      'succeeded',
      { state: 'succeeded', cancelled_by_id: null },
    ],
  ])('a called one %s', async (_name, state, expected) => {
    const { runId, named, turn } = await composed();
    await turn();
    const [called] = await named('middle');
    await world.db.owner.query(
      `update workflow_run set state = $2::text, started_at = now(),
         finished_at = case when $2::text = 'succeeded' then now() end,
         lease_id = case when $2::text = 'running' then gen_random_uuid() end,
         lease_until = case when $2::text = 'running' then now() + interval '2 minutes' end
        where id = $1`,
      [called?.id, state],
    );

    await world.db.cancel(runId);
    await world.conclusions.conclude({ id: runId, tenantId: called?.tenant_id ?? '' });

    expect(await named('middle')).toMatchObject([expected]);
    expect(await world.db.runRow(runId)).toMatchObject({ ...CANCELLED, concluded: true });
  });

  it('Who waits for a failure does not start, and who waits for `CANCELLED` or for any end does', async () => {
    const tenantId = randomTenantId();
    const source = await world.publish(tenantId, 'deploy', chain(webhook('a')));
    const followers: Record<string, SeededWorkflow> = {};
    for (const [name, results] of [
      ['cancelled', ['CANCELLED']],
      ['failures', ['FAILED']],
      ['both', ['SUCCESS', 'FAILED']],
      ['any', undefined],
    ] as const) {
      const options = results === undefined ? {} : { results };
      followers[name] = await world.publish(tenantId, name, startedBy(onRunEnd('deploy', options)));
    }
    const started = async () =>
      (await world.runsOf(tenantId)).filter(({ workflow }) => workflow in followers);

    const runId = await world.launch(source, { causedBy: [ANA] });
    await world.db.cancel(runId);
    await world.conclude();

    const runs = await started();
    expect(runs.map(({ workflow }) => workflow).sort()).toEqual(['any', 'cancelled']);
    for (const run of runs) {
      expect(run).toMatchObject({ trigger: 'ended', state: 'queued', caused_by: [ANA, CANCELLER] });
      expect(run.trigger_output).toMatchObject({
        workflowRun: { identifier: runId, workflowIdentifier: 'deploy', result: 'CANCELLED' },
      });
    }
  });
});
